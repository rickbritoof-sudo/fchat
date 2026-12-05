// Posts panel, phase 3: publishing now, on Instagram. Order of every call, nothing skips a step:
//   1. the post is the owner's, for this account, and the owner approved it
//   2. the account's switches allow publishing (master ON and posts ON) - checked BEFORE any call to Meta
//   3. the post is claimed ('publishing'), so a second call never sends it twice
//   4. container(s) -> wait until Meta finished processing -> media_publish -> permalink -> first comment
// A failure marks the post 'failed' with Meta's reason and keeps the draft. A Meta rate limit keeps
// the post as it was and answers 429 with Retry-After. A Reel still processing keeps its container
// and answers 202: the next call picks it up without creating another container.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { audit, type Actor } from "./coordinator-agents"
import { IgError } from "./instagram"
import { publishesVia, RATE_LIMIT_CODES, type InstagramPublisher } from "./instagram-publish"
import { canPublishToPage, FB_DAILY_API_POSTS, facebookPublisher, type FacebookPublisher } from "./facebook-publish"
import { canPublishToThreads, threadsPublisher } from "./threads-publish"
import { publishGate } from "./switches"
import { getPost, postView, previewCaption, type PostRow } from "./social-posts"

export type PublishDeps = {
  db: Db
  encKey: string
  publisherFor: (platform: string) => InstagramPublisher
  /** Facebook Page publisher (tests pass a fake). */
  facebookPublisher?: FacebookPublisher
  /** Threads publisher (tests pass a fake). Same shape as the Instagram one. */
  threadsPublisher?: InstagramPublisher
  /** Longest wait for Meta to process media inside one call. Tests shorten it. */
  waitMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => Date
}

export type PublishResult =
  | { status: 200; body: { ok: true; published: true; post: ReturnType<typeof postView> } }
  | { status: 202; body: { ok: true; processing: true; message: string; post: ReturnType<typeof postView> } }
  | { status: number; body: { ok: false; error: { code: string; message: string } }; headers?: Record<string, string> }

const fail = (status: number, code: string, message: string, headers?: Record<string, string>): PublishResult => ({ status, body: { ok: false, error: { code, message } }, headers })

const isVideo = (url: string) => /\.(mp4|mov)(\?|#|$)/i.test(url)
const clean = (m: string) => m.replace(/access_token=[^&\s]+/gi, "access_token=***").replace(/Bearer\s+\S+/gi, "Bearer ***").slice(0, 500)

class Processing extends Error {}
class MetaRejected extends Error {}

/** The fields Meta wants for each kind. A plain "video" is published as a Reel (Meta no longer takes feed VIDEO). */
export function containerFields(p: Pick<PostRow, "type" | "media_urls">, caption: string, platform = "instagram"): Record<string, string> {
  const [first] = p.media_urls
  if (platform === "threads") {
    // Threads: text lives in "text"; a text post has no media
    const text: Record<string, string> = caption ? { text: caption } : {}
    if (p.type === "image") return { media_type: "IMAGE", image_url: first, ...text }
    if (p.type === "video") return { media_type: "VIDEO", video_url: first, ...text }
    return { media_type: "TEXT", ...text }
  }
  const cap: Record<string, string> = caption ? { caption } : {}
  if (p.type === "image") return { image_url: first, ...cap }
  return { media_type: "REELS", video_url: first, share_to_feed: "true", ...cap }
}

async function waitFinished(d: PublishDeps, pub: InstagramPublisher, token: string, containerId: string) {
  const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  const deadline = Date.now() + (d.waitMs ?? 40_000)
  for (;;) {
    const s = await pub.containerStatus(token, containerId)
    if (s.status_code === "FINISHED") return
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") throw new MetaRejected(`Meta could not process the media (${s.status_code}${s.status ? `: ${s.status}` : ""})`)
    if (Date.now() >= deadline) throw new Processing()
    await sleep(d.pollMs ?? 4000)
  }
}

async function buildContainer(d: PublishDeps, pub: InstagramPublisher, token: string, igUserId: string, p: PostRow, caption: string, platform: string): Promise<string> {
  if (p.type !== "carousel") return (await pub.createContainer(token, igUserId, containerFields(p, caption, platform))).id
  const children: string[] = []
  for (const url of p.media_urls) {
    const c = await pub.createContainer(token, igUserId, isVideo(url) ? { is_carousel_item: "true", media_type: "VIDEO", video_url: url } : { is_carousel_item: "true", image_url: url })
    children.push(c.id)
  }
  for (const id of children) await waitFinished(d, pub, token, id)
  return (await pub.createContainer(token, igUserId, { media_type: "CAROUSEL", children: children.join(","), ...(caption ? { caption } : {}) })).id
}

export const MISSING_THREADS_PERMISSION = "this Threads profile has no permission to publish (threads_content_publish): the owner reconnects it in Conectar contas and accepts every permission (nothing was sent)"
export const MISSING_PERMISSION = "this Page has no permission to publish: the owner reconnects it in Conectar cuentas and keeps pages_manage_posts ticked (nothing was sent)"

async function waitReel(d: PublishDeps, fb: FacebookPublisher, token: string, videoId: string) {
  const sleep = d.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)))
  const deadline = Date.now() + (d.waitMs ?? 40_000)
  for (;;) {
    const s = await fb.reelStatus(token, videoId)
    if (s.status === "ready") return
    if (s.status === "error") throw new MetaRejected(`Facebook could not process the Reel${s.detail ? `: ${s.detail}` : ""}`)
    if (Date.now() >= deadline) throw new Processing()
    await sleep(d.pollMs ?? 4000)
  }
}

/** The Page flows (see facebook-publish.ts). A Reel keeps "fb:<video id>[:done]" in container_id to resume without redoing a phase. */
async function sendToPage(d: PublishDeps, fb: FacebookPublisher, token: string, pageId: string, p: PostRow, caption: string, saved: string | null): Promise<{ mediaId: string; permalink: string | null }> {
  const [url] = p.media_urls
  let mediaId: string
  if (p.type === "text") mediaId = (await fb.publishText(token, pageId, caption)).id
  else if (p.type === "image") {
    const r = await fb.publishPhoto(token, pageId, url, caption)
    mediaId = r.postId ?? r.id
  } else if (p.type === "video") mediaId = (await fb.publishVideo(token, pageId, url, caption)).id
  else if (p.type === "reel") {
    let ref = saved?.startsWith("fb:") ? saved : null
    if (!ref || !ref.endsWith(":done")) {
      let videoId = ref ? ref.slice(3) : null
      if (!videoId) {
        videoId = (await fb.reelStart(token, pageId)).videoId
        await d.db.query(`update social_posts set container_id = $2 where id = $1`, [p.id, `fb:${videoId}`])
      }
      await fb.reelUpload(token, videoId, url)
      await fb.reelFinish(token, pageId, videoId, caption)
      ref = `fb:${videoId}:done`
      await d.db.query(`update social_posts set container_id = $2 where id = $1`, [p.id, ref])
    }
    mediaId = ref.slice(3, -":done".length)
    await waitReel(d, fb, token, mediaId) // never reports a Reel that is still processing as published
  } else throw new MetaRejected(`a Facebook Page does not publish a ${p.type} post`)
  return { mediaId, permalink: await fb.permalink(token, mediaId) }
}

const attempt = (db: Db, postId: string, ok: boolean, error?: string) => db.query(`insert into social_post_attempts (post_id, ok, error) values ($1, $2, $3)`, [postId, ok, error ?? null])

/**
 * Publishes one approved post of one account right now. `actor` is the owner on the page
 * ("panel") or a Coordinator key; either way the owner's approval of THIS post must already exist.
 */
export async function publishNow(d: PublishDeps, actor: Actor, accountId: string, postId: string): Promise<PublishResult> {
  const { db } = d
  const [acc] = await db.query<{ id: string; platform: string; ig_user_id: string; status: string; access_token_enc: Uint8Array; scopes: string[] }>(
    `select id, platform, ig_user_id, status, access_token_enc, scopes from ig_accounts where id = $1 and user_id = $2`,
    [accountId, actor.userId],
  )
  if (!acc) return fail(404, "not_found", "account not found")
  const p = await getPost(db, actor.userId, acc.id, postId)
  if (!p) return fail(404, "not_found", "post not found")
  if (p.status === "published") return fail(409, "already_published", "this post is already published")
  if (p.status === "publishing" && Date.now() - p.updated_at.getTime() < 10 * 60_000) return fail(409, "publishing_in_progress", "this post is being sent right now")
  if (!p.approved_at || !["approved", "failed", "scheduled", "publishing"].includes(p.status)) {
    return fail(422, "not_approved", "publishing needs the owner's approval of this post first (POST .../approve)")
  }
  // the switches, before any call to Meta
  const gate = await publishGate(db, acc.id, "post")
  if (gate) return fail(422, gate.code, gate.message)
  if (!publishesVia(acc.platform) && acc.platform !== "threads") return fail(422, "unsupported_platform", "this account kind does not publish posts")
  const page = acc.platform === "facebook"
  // a Page without the publishing permission is shown as such and nothing is sent
  if (page && !canPublishToPage(acc.scopes)) return fail(422, "missing_permission", MISSING_PERMISSION)
  if (acc.platform === "threads" && !canPublishToThreads(acc.scopes)) return fail(422, "missing_permission", MISSING_THREADS_PERMISSION)
  if (acc.status !== "ok") return fail(409, "account_not_ok", `the account is ${acc.status}; reconnect it in the dashboard`)

  const token = decrypt(acc.access_token_enc, d.encKey)
  const pub = page ? null : acc.platform === "threads" ? (d.threadsPublisher ?? threadsPublisher()) : d.publisherFor(acc.platform)
  const fbPub = page ? (d.facebookPublisher ?? facebookPublisher()) : null

  // Meta's own publishing limit: stop before sending, keep the post as it is
  if (page) {
    // 30 API-published posts per Page in 24 hours: we count ours
    const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from social_posts where ig_account_id = $1 and status = 'published' and published_at > now() - interval '24 hours'`, [acc.id])
    if (n >= FB_DAILY_API_POSTS) return fail(429, "rate_limited", `Facebook allows ${FB_DAILY_API_POSTS} API-published posts per Page in 24 hours (${n} used); try again later`, { "Retry-After": "3600" })
  } else {
    try {
      const q = await pub!.quota(token, acc.ig_user_id)
      if (q && q.used >= q.total) return fail(429, "rate_limited", `${acc.platform === "threads" ? "Threads" : "Instagram"}'s publishing limit for this account is used up (${q.used}/${q.total}); try again later`, { "Retry-After": String(q.windowSeconds) })
    } catch {
      /* the limit lookup is advisory: the publish call below still reports a limit */
    }
  }

  const before = p.status
  // claim: only one caller moves it to 'publishing'
  const [claimed] = await db.query<{ id: string }>(
    `update social_posts set status = 'publishing', attempts = attempts + 1, updated_at = now(), error = null
     where id = $1 and user_id = $2 and ig_account_id = $3
       and (status in ('approved', 'failed', 'scheduled') or (status = 'publishing' and updated_at < now() - interval '10 minutes'))
     returning id`,
    [p.id, actor.userId, acc.id],
  )
  if (!claimed) return fail(409, "publishing_in_progress", "this post changed a moment ago: read it again")

  const caption = previewCaption({ caption: p.caption, hashtags: p.hashtags })
  let containerId = p.container_id
  try {
    let mediaId: string
    let permalink: string | null
    let comment: (text: string) => Promise<unknown>
    if (page) {
      const r = await sendToPage(d, fbPub!, token, acc.ig_user_id, p, caption, containerId)
      ;({ mediaId, permalink } = r)
      comment = (text) => fbPub!.comment(token, mediaId, text)
    } else {
      if (!containerId) {
        containerId = await buildContainer(d, pub!, token, acc.ig_user_id, p, caption, acc.platform)
        await db.query(`update social_posts set container_id = $2 where id = $1`, [p.id, containerId])
      }
      await waitFinished(d, pub!, token, containerId) // never publishes a container still processing
      mediaId = (await pub!.publish(token, acc.ig_user_id, containerId)).id
      permalink = await pub!.permalink(token, mediaId).catch(() => null)
      comment = (text) => pub!.comment(token, mediaId, text)
    }
    await db.query(
      `update social_posts set status = 'published', media_id = $2, permalink = $3, published_at = now(), container_id = null, error = null, updated_at = now() where id = $1`,
      [p.id, mediaId, permalink],
    )
    await attempt(db, p.id, true)
    // the owner's exact first comment, once; its failure never undoes the post
    if (p.first_comment) {
      await comment(p.first_comment).catch(async (e) => attempt(db, p.id, true, `first comment not posted: ${clean(e instanceof Error ? e.message : String(e))}`))
    }
    const done = (await getPost(db, actor.userId, acc.id, p.id))!
    await audit(db, actor, { action: "post.publish", targetType: "post", targetId: p.id, before: { status: before }, after: { status: "published", mediaId }, confirmed: true })
    return { status: 200, body: { ok: true, published: true, post: postView(done) } }
  } catch (e) {
    if (e instanceof Processing) {
      // keep the container: the next call continues from it
      await db.query(`update social_posts set status = $2, attempts = greatest(attempts - 1, 0), updated_at = now() where id = $1`, [p.id, before === "publishing" ? "approved" : before])
      const cur = (await getPost(db, actor.userId, acc.id, p.id))!
      return { status: 202, body: { ok: true, processing: true, message: "Meta is still processing the media: call publish again in a minute (nothing was published)", post: postView(cur) } }
    }
    const rate = e instanceof IgError && (RATE_LIMIT_CODES.includes(e.code ?? -1) || e.status === 429)
    if (rate) {
      await db.query(`update social_posts set status = $2, attempts = greatest(attempts - 1, 0), updated_at = now() where id = $1`, [p.id, before === "publishing" ? "approved" : before])
      return fail(429, "rate_limited", `${acc.platform === "threads" ? "Threads" : "Instagram"}'s rate or publishing limit was reached; the post is kept, try again later`, { "Retry-After": "3600" })
    }
    const raw = e instanceof Error ? e.message : String(e)
    const message = e instanceof IgError && e.tokenInvalid ? `the ${acc.platform === "threads" ? "Threads" : "Instagram"} login expired or was revoked: reconnect the account (${clean(raw)})` : clean(raw)
    await db.query(`update social_posts set status = 'failed', error = $2, container_id = null, updated_at = now() where id = $1`, [p.id, message])
    await attempt(db, p.id, false, message)
    await audit(db, actor, { action: "post.publish_failed", targetType: "post", targetId: p.id, before: { status: before }, after: { status: "failed", error: message }, confirmed: true })
    return fail(e instanceof IgError && e.tokenInvalid ? 409 : 502, e instanceof IgError && e.tokenInvalid ? "meta_login_expired" : "meta_error", message)
  }
}
