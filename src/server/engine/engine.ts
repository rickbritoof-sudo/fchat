// The engine: takes events from webhook_events and runs the automations.
//
//   comment → which trigger applies? → contact + run → private reply
//   button tap → opens the 24 h window → follows the graph
//   check_follow → is_user_follow_business → yes / no branch
//
// Each event is claimed by marking it 'done' before processing it, at most once.
// Whatever fails stays 'failed' with the error. Repeated sends are prevented by
// the database unique constraints and the run's optimistic advance.

import type { Db } from "../db"
import { channelFor, matchedKeyword, recordOrigin } from "../contact-origin"
import { decrypt } from "../crypto"
import { isOn } from "../switches"
import { IgError, type IgRecipient, type InstagramClient } from "../instagram"
import { matchesKeyword, normalizeKeyword } from "@/lib/keywords"
import type { AiClient } from "../ai/openrouter"
import { answerDm, onEcho } from "../ai/dm"
import { queueCommentReply } from "../ai/comments"
import { seedDefaultFields } from "../ai/contact-data"
import type { LeadField } from "@/lib/wizard"
import { LEAD_FIELD_KEY, parseLead, type Lead } from "./lead"
import { evaluateCondition } from "./conditions"
import { runActions } from "./actions"
import { isSkip, parseAnswer } from "./answer"
import { LIMITS } from "@/lib/message"
import {
  type CollectNode,
  type Graph,
  type SendMessageNode,
  END_NODE,
  findNode,
  nextAfterTap,
  parseInputPayload,
  parsePayload,
  toIgMessage,
  waitsForTap,
} from "./graph"

export type EngineDeps = {
  db: Db
  ig: InstagramClient
  /** Client for Facebook Pages. Without it, Page events use ig (tests). */
  fb?: InstagramClient
  /** Client for WhatsApp numbers. */
  wa?: InstagramClient
  /** Client for Instagram accounts connected with the unified login (Page token). */
  igfb?: InstagramClient
  /** OpenRouter client for the AI assistant. Without it, the AI never answers (tests). */
  ai?: AiClient
  encKey: string
  now?: () => Date
  log?: (msg: string, data?: unknown) => void
}

const HOUR = 3600_000
const WINDOW_MS = 24 * HOUR
const PRIVATE_REPLY_MS = 7 * 24 * HOUR

type Account = {
  id: string
  ig_user_id: string
  username: string
  access_token_enc: Uint8Array
  status: string
  platform?: "instagram" | "facebook" | "instagram_fb" | "whatsapp"
  user_id?: string
}

/** The same engine for both networks: only the client that talks to Meta changes. */
function forAccount(deps: EngineDeps, account: Account): EngineDeps {
  if (account.platform === "facebook" && deps.fb) return { ...deps, ig: deps.fb }
  if (account.platform === "instagram_fb" && deps.igfb) return { ...deps, ig: deps.igfb }
  if (account.platform === "whatsapp" && deps.wa) return { ...deps, ig: deps.wa }
  return deps
}
type Contact = { id: string; igsid: string; last_inbound_at: Date | null }
type Run = {
  id: string
  contact_id: string
  automation_id: string
  version_id: string
  comment_event_id: string | null
  current_node: string | null
  status: string
  attempts?: number
  vars: { loops?: Record<string, number>; lead_asks?: number; extra?: string; extra_asks?: number; skipped?: string[]; consent?: boolean; consent_asks?: number }
}
type Trigger = {
  id: string
  automation_id: string
  post_scope: "specific" | "any" | "next"
  media_id: string | null
  media_ids: string[]
  public_replies: string[]
  keywords_include: string[]
  keywords_exclude: string[]
  match: "any" | "contains" | "exact"
  armed_at: Date | null
}

type Ctx = EngineDeps & { account: Account; token: string; graph: Graph; contact: Contact; run: Run }

const isUnique = (e: unknown) => (e as { code?: string })?.code === "23505"

/** Waits between retries of a send, in minutes. They cover Meta's one-hour limit window. */
const RETRY_DELAYS_MIN = [1, 3, 10, 20, 30, 45]

/** Errors that fix themselves by waiting: Meta usage limits, 5xx errors, network or timeout. */
function isTransient(e: unknown): boolean {
  if (!(e instanceof IgError)) return true
  if (e.status >= 500) return true
  return e.code !== undefined && [1, 2, 4, 17, 32, 341, 613].includes(e.code)
}

// ─── cola ────────────────────────────────────────────────────────────────

export async function processPending(deps: EngineDeps, limit = 25): Promise<number> {
  let n = 0
  for (; n < limit; n++) {
    const [ev] = await deps.db.query<{ id: string; field: string; ig_user_id: string; payload: unknown }>(
      `update webhook_events set status = 'done', processed_at = now()
       where id = (select id from webhook_events where status = 'pending'
                   order by received_at limit 1 for update skip locked)
       returning id, field, ig_user_id, payload`,
    )
    if (!ev) break
    deps.log?.("event", { field: ev.field, id: ev.id })
    try {
      await processEvent(deps, ev)
    } catch (e) {
      deps.log?.("event failed", { id: ev.id, error: String(e) })
      await deps.db.query(`update webhook_events set status = 'failed', error = $2 where id = $1`, [ev.id, String(e)])
    }
  }
  return n
}

async function processEvent(baseDeps: EngineDeps, ev: { id: string; field: string; ig_user_id: string; payload: unknown }) {
  const [account] = await baseDeps.db.query<Account>(
    `select id, ig_user_id, username, access_token_enc, status, platform, user_id from ig_accounts where ig_user_id = $1`,
    [ev.ig_user_id],
  )
  if (!account || account.status !== "ok") {
    await baseDeps.db.query(`update webhook_events set status = 'ignored', error = 'unknown or inactive account' where id = $1`, [ev.id])
    return
  }
  const deps = forAccount(baseDeps, account)
  const token = decrypt(account.access_token_enc, deps.encKey)
  if (ev.field === "comments") {
    const c = ev.payload as CommentValue
    await onComment(deps, account, token, c)
    // an Instagram comment carries the person's IGSID, which can be asked for the photo; a Page comment's id cannot
    if (c.from?.id && account.platform !== "facebook") await refreshProfilePic(deps, account, token, c.from.id)
    return
  }
  if (ev.field === "echo") return onEcho(deps.db, account, ev.payload as Parameters<typeof onEcho>[2])
  const m = ev.payload as MessagingEvent
  const done = async (p: Promise<unknown>) => {
    await p
    await refreshProfilePic(deps, account, token, m.sender.id)
  }
  if (m.postback) return done(onTap(deps, account, token, m.sender.id, m.postback.payload, m.postback.title))
  if (m.message?.quick_reply) return done(onTap(deps, account, token, m.sender.id, m.message.quick_reply.payload, m.message.text))
  if (m.message) return done(onInboundText(deps, account, m))
}

const PIC_MAX_AGE = "3 days"

/**
 * Fetches the contact's profile photo when we have none or it is old (Meta's links expire).
 * Best effort: the attempt is stamped first, so a failing call is not repeated on every message.
 */
async function refreshProfilePic(deps: EngineDeps, account: Account, token: string, igsid: string): Promise<void> {
  try {
    const getPic = deps.ig.getProfilePic
    if (!getPic) return
    const [c] = await deps.db.query<{ id: string }>(
      `select id from contacts where ig_account_id = $1 and igsid = $2 and (profile_pic_at is null or profile_pic_at < now() - $3::interval)`,
      [account.id, igsid, PIC_MAX_AGE],
    )
    if (!c) return
    await deps.db.query(`update contacts set profile_pic_at = now() where id = $1`, [c.id])
    const url = await getPic.call(deps.ig, token, igsid)
    if (url) await deps.db.query(`update contacts set profile_pic_url = $2 where id = $1`, [c.id, url.slice(0, 2000)])
  } catch (e) {
    deps.log?.("profile photo failed", { contact: igsid, error: String(e) })
  }
}

/** Contacts that never had a photo fetched: a few per cycle, newest conversations first. */
export async function backfillProfilePics(baseDeps: EngineDeps, limit = 12): Promise<number> {
  const rows = await baseDeps.db.query<{ igsid: string } & Account>(
    `select c.igsid, a.id, a.ig_user_id, a.username, a.access_token_enc, a.status, a.platform, a.user_id
     from contacts c join ig_accounts a on a.id = c.ig_account_id
     where c.profile_pic_at is null and a.status = 'ok' and a.platform in ('instagram', 'instagram_fb')
     order by c.last_message_at desc nulls last limit $1`,
    [limit],
  )
  for (const r of rows) {
    const account: Account = { id: r.id, ig_user_id: r.ig_user_id, username: r.username, access_token_enc: r.access_token_enc, status: r.status, platform: r.platform, user_id: r.user_id }
    const deps = forAccount(baseDeps, account)
    await refreshProfilePic(deps, account, decrypt(account.access_token_enc, deps.encKey), r.igsid)
  }
  return rows.length
}

// ─── comentarios ─────────────────────────────────────────────────────────

type CommentValue = {
  id: string
  text?: string
  from?: { id?: string; username?: string }
  media?: { id?: string }
  parent_id?: string
}

/** At most this many likes per Page per hour: a burst of likes looks like spam to Meta. */
export const LIKES_PER_HOUR = 60

/**
 * Likes the comment as the Page when the owner turned "like_comments" on (off by default)
 * and the automation switch is on. Page accounts only. A failure never stops the comment.
 */
async function maybeLikeComment(deps: EngineDeps, account: Account, token: string, commentEventId: string, commentId: string) {
  if (account.platform !== "facebook" || !deps.ig.likeComment) return
  const { db } = deps
  if (!(await isOn(db, account.id, "like_comments")) || !(await isOn(db, account.id, "automation"))) return
  const [{ n }] = await db.query<{ n: number }>(
    `select count(*)::int as n from comment_events where ig_account_id = $1 and liked_at > now() - interval '1 hour'`,
    [account.id],
  )
  if (n >= LIKES_PER_HOUR) {
    await db.query(`update comment_events set like_error = 'hourly cap reached' where id = $1`, [commentEventId])
    return
  }
  try {
    await deps.ig.likeComment(token, commentId)
    await db.query(`update comment_events set liked_at = now() where id = $1`, [commentEventId])
  } catch (e) {
    await db.query(`update comment_events set like_error = $2 where id = $1`, [commentEventId, String(e instanceof Error ? e.message : e).slice(0, 300)])
  }
}

async function onComment(deps: EngineDeps, account: Account, token: string, c: CommentValue) {
  const { db } = deps
  const igsid = c.from?.id
  const mediaId = c.media?.id
  if (!igsid || !mediaId) return
  if (igsid === account.ig_user_id) return // our own comments and public replies

  const [ce] = await db.query<{ id: string }>(
    `insert into comment_events (ig_account_id, comment_id, media_id, igsid, username, text, commented_at)
     values ($1, $2, $3, $4, $5, $6, now())
     on conflict (ig_account_id, comment_id) do nothing returning id`,
    [account.id, c.id, mediaId, igsid, c.from?.username ?? null, c.text ?? ""],
  )
  if (!ce) return // already seen

  // the owner turned automations off for this account: they stay saved but do not fire
  // (the AI's own public replies are another module and go on)
  if (!(await isOn(db, account.id, "automation"))) {
    await db.query(`update comment_events set status = 'ignored' where id = $1`, [ce.id])
    await queueCommentReply(db, account.id, ce.id, deps.now?.())
    return
  }

  await maybeLikeComment(deps, account, token, ce.id, c.id)

  const trigger = await matchTrigger(deps, account, token, mediaId, c.text ?? "")
  if (!trigger) {
    await db.query(`update comment_events set status = 'ignored' where id = $1`, [ce.id])
    // no automation took it: the agent answers it in public a few minutes later, if it answers comments
    await queueCommentReply(db, account.id, ce.id, deps.now?.())
    return
  }

  const [auto] = await db.query<{ live_version_id: string; graph: Graph }>(
    `select a.live_version_id, v.graph from automations a
     join automation_versions v on v.id = a.live_version_id
     where a.id = $1 and a.status = 'live'`,
    [trigger.automation_id],
  )
  if (!auto) {
    await db.query(`update comment_events set status = 'ignored' where id = $1`, [ce.id])
    return
  }

  const contact = await upsertContact(db, account.id, igsid, c.from?.username)
  await recordOrigin(db, contact.id, {
    channel: channelFor(account.platform ?? "instagram", "comment"),
    postId: mediaId,
    keyword: trigger.match === "any" ? null : matchedKeyword(trigger.keywords_include, c.text ?? ""),
  })
  try {
    await db.query(`update comment_events set status = 'matched', trigger_id = $2, contact_id = $3 where id = $1`, [
      ce.id,
      trigger.id,
      contact.id,
    ])
  } catch (e) {
    if (!isUnique(e)) throw e
    // we already replied to this person on this post with this trigger
    await db.query(
      `update comment_events set status = 'ignored', contact_id = $2, error = '{"reason":"already answered on this post"}' where id = $1`,
      [ce.id, contact.id],
    )
    return
  }

  // if they had a live run of this automation, it is cancelled and a new one starts
  await db.query(
    `update flow_runs set status = 'cancelled', finished_at = now()
     where contact_id = $1 and automation_id = $2 and status in ('running','waiting')`,
    [contact.id, trigger.automation_id],
  )
  const [run] = await db.query<Run>(
    `insert into flow_runs (contact_id, automation_id, version_id, comment_event_id)
     values ($1, $2, $3, $4) returning *`,
    [contact.id, trigger.automation_id, auto.live_version_id, ce.id],
  )
  await event(db, run, "triggered")
  await advance({ ...deps, account, token, graph: auto.graph, contact, run }, auto.graph.start, null)
  await publicReply(deps, token, ce.id, c.id, trigger, run)
}

/** A random reply under the comment, only if the DM went out. If it fails, nothing stops. */
async function publicReply(deps: EngineDeps, token: string, ceId: string, commentId: string, trigger: Trigger, run: Run) {
  if (!trigger.public_replies.length) return
  const [ce] = await deps.db.query<{ status: string }>(`select status from comment_events where id = $1`, [ceId])
  if (ce?.status !== "replied") return
  const text = trigger.public_replies[Math.floor(Math.random() * trigger.public_replies.length)]
  try {
    const r = await deps.ig.replyToComment(token, commentId, text)
    await deps.db.query(`update comment_events set public_reply_id = $2 where id = $1`, [ceId, r.id])
    await event(deps.db, run, "public_replied")
  } catch (e) {
    deps.log?.("public reply failed", { comment: commentId, error: String(e) })
  }
}

/**
 * Priority between triggers that would all fire on the same comment, lowest first:
 * 1. scope: a trigger tied to posts, "specific" or "next", beats one for any post;
 * 2. keywords: a trigger with keywords beats one that takes any comment;
 * 3. age: the oldest trigger wins.
 * Only one trigger runs per comment, so the person never gets two DMs.
 */
export function triggerRank(t: Pick<Trigger, "post_scope" | "match" | "keywords_include">): number {
  const scope = t.post_scope === "any" ? 1 : 0
  const words = t.match === "any" || t.keywords_include.length === 0 ? 1 : 0
  return scope * 2 + words
}

/** Whether a comment's text fires the trigger: the same comparison for firing and for priority. */
export function textMatches(t: Pick<Trigger, "match" | "keywords_include" | "keywords_exclude">, text: string): boolean {
  if (t.keywords_exclude.some((k) => matchesKeyword(text, k))) return false
  if (t.match === "any" || t.keywords_include.length === 0) return true
  return t.keywords_include.some((k) => matchesKeyword(text, k))
}

async function matchTrigger(deps: EngineDeps, account: Account, token: string, mediaId: string, text: string) {
  // paused, stopped or unpublished automations are left out here, so they never block another one
  const triggers = await deps.db.query<Trigger>(
    `select t.* from triggers t join automations a on a.id = t.automation_id
     where t.ig_account_id = $1 and t.type = 'comment' and t.is_active and a.status = 'live'
       and a.live_version_id is not null
     order by t.created_at, t.id`,
    [account.id],
  )
  // sort is stable: within the same rank the query order, oldest first, is kept
  const ordered = triggers.filter((t) => textMatches(t, text)).sort((a, b) => triggerRank(a) - triggerRank(b))
  for (const t of ordered) {
    if (t.post_scope === "specific" && !t.media_ids.includes(mediaId)) continue
    if (t.post_scope === "next") {
      if (t.media_id && t.media_id !== mediaId) continue
      if (!t.media_id) {
        // Instagram does not notify new posts: the first comment on a new post assigns it
        const media = await deps.ig.getMedia(token, mediaId).catch(() => null)
        if (!media || !t.armed_at || new Date(media.timestamp) <= t.armed_at) continue
        await deps.db.query(`update triggers set media_id = $2 where id = $1 and media_id is null`, [t.id, mediaId])
      }
    }
    return t
  }
  return null
}

// ─── button taps and messages ──────────────────────────────────────────────

type MessagingEvent = {
  sender: { id: string }
  timestamp?: number
  postback?: { payload?: string; title?: string; mid?: string }
  message?: {
    mid?: string
    text?: string
    quick_reply?: { payload?: string }
    /** Instagram: a reply to one of the business's stories. */
    reply_to?: { story?: { id?: string; url?: string }; mid?: string }
    /** Photos, audio, video... and story_mention when someone mentions the business in a story. */
    attachments?: { type?: string; payload?: { url?: string } }[]
  }
}

/** What kind of message arrived, how it is stored and how the AI treats it. */
export function classifyInbound(m: MessagingEvent["message"]): { kind: "text" | "story_reply" | "story_mention" | "media"; body: Record<string, unknown> } {
  const text = m?.text ?? ""
  const atts = m?.attachments ?? []
  const mention = atts.find((a) => a.type === "story_mention")
  if (mention) return { kind: "story_mention", body: { text, story: { url: mention.payload?.url ?? null } } }
  if (m?.reply_to?.story) return { kind: "story_reply", body: { text, story: { id: m.reply_to.story.id ?? null, url: m.reply_to.story.url ?? null } } }
  if (atts.length && !text) {
    return { kind: "media", body: { text, attachments: atts.map((a) => ({ type: a.type ?? "file", url: a.payload?.url ?? null })) } }
  }
  return { kind: "text", body: { text } }
}

async function onTap(
  deps: EngineDeps,
  account: Account,
  token: string,
  sender: string,
  payload: string | undefined,
  title: string | undefined,
) {
  const { db } = deps
  const p = parsePayload(payload)
  if (p && account.platform === "facebook") await linkMessengerId(db, account, p.runId, sender)
  const contact = await upsertContact(db, account.id, sender, undefined, { inbound: true })
  await recordOrigin(db, contact.id, { channel: channelFor(account.platform ?? "instagram", "dm") })
  await db.query(`insert into messages (contact_id, direction, kind, body) values ($1, 'in', 'postback', $2)`, [
    contact.id,
    JSON.stringify({ payload, title }),
  ])
  // the tap answers a question of a collect step: it counts as the person typing the option
  const input = parseInputPayload(payload)
  if (input && title) {
    if (!(await isOn(db, account.id, "automation"))) return
    const [r] = await db.query<{ id: string }>(`select id from flow_runs where id = $1 and contact_id = $2`, [input.runId, contact.id])
    if (r) await continueCollect(deps, account, contact, title)
    return
  }
  if (!p) return
  if (!(await isOn(db, account.id, "automation"))) return // automations off: the tap is recorded, no flow moves
  const [run] = await db.query<Run>(`select * from flow_runs where id = $1 and contact_id = $2`, [p.runId, contact.id])
  if (!run || run.status !== "waiting") return // not this person's, or it already moved on, as in a repeated tap
  const [v] = await db.query<{ graph: Graph }>(`select graph from automation_versions where id = $1`, [run.version_id])
  const node = findNode(v.graph, run.current_node)
  if (!node || node.type !== "send_message") return
  const tap = nextAfterTap(node, p.buttonId)
  if (!tap.found) return
  const [claimed] = await db.query<Run>(
    `update flow_runs set status = 'running', waiting_for = null where id = $1 and status = 'waiting' returning *`,
    [run.id],
  )
  if (!claimed) return
  if (node.private_reply) await event(db, claimed, "opened")
  const ctx: Ctx = { ...deps, account, token, graph: v.graph, contact, run: claimed }
  if (tap.next) await advance(ctx, tap.next, claimed.current_node)
  else await finish(db, claimed.id, "done")
}

/**
 * Facebook only. Someone who commented on a Page post has a Page id that is not their
 * Messenger id, so the contact made from the comment cannot receive DMs. Their first
 * tap on a button of our private reply carries the run id: the contact of that run,
 * if it only came from a comment, takes the Messenger id. If the person already had
 * a Messenger contact, the run moves to it.
 */
async function linkMessengerId(db: Db, account: Account, runId: string, psid: string) {
  const [row] = await db.query<{ contact_id: string; igsid: string; last_inbound_at: Date | null }>(
    `select r.contact_id, c.igsid, c.last_inbound_at from flow_runs r join contacts c on c.id = r.contact_id
     where r.id = $1 and c.ig_account_id = $2 and r.status = 'waiting'`,
    [runId, account.id],
  )
  if (!row || row.igsid === psid || row.last_inbound_at) return
  const [existing] = await db.query<{ id: string }>(`select id from contacts where ig_account_id = $1 and igsid = $2`, [account.id, psid])
  try {
    if (existing) {
      await db.query(`update flow_runs set contact_id = $2 where id = $1`, [runId, existing.id])
      await db.query(`update comment_events set contact_id = $2 where contact_id = $1`, [row.contact_id, existing.id])
    } else {
      await db.query(`update contacts set igsid = $2 where id = $1`, [row.contact_id, psid])
    }
  } catch (e) {
    if (!isUnique(e)) throw e
  }
}

async function onInboundText(deps: EngineDeps, account: Account, m: MessagingEvent) {
  const contact = await upsertContact(deps.db, account.id, m.sender.id, undefined, { inbound: true })
  const { kind, body } = classifyInbound(m.message)
  const story = kind === "story_reply" || kind === "story_mention"
  await recordOrigin(deps.db, contact.id, {
    channel: channelFor(account.platform ?? "instagram", story ? "story" : "dm"),
    postId: kind === "story_reply" ? ((body.story as { id?: string | null } | undefined)?.id ?? null) : null,
  })
  await deps.db.query(`insert into messages (contact_id, direction, mid, kind, body) values ($1, 'in', $2, $3, $4) on conflict do nothing`, [
    contact.id,
    m.message?.mid ?? null,
    kind,
    JSON.stringify(body),
  ])
  // the AI answers texts, keywords, story replies and story mentions (see ai/triggers.ts)
  const text = m.message?.text ?? ""
  // a flow waiting for the person's data takes the answer first; the AI does not answer it
  if (kind === "text" && text.trim() && (await isOn(deps.db, account.id, "automation")) && (await continueCollect(deps, account, contact, text))) return
  // a voice message: the AI transcribes it (or asks the person to write), see ai/audio.ts
  const audioUrl = kind === "media" ? m.message?.attachments?.find((x) => x.type === "audio")?.payload?.url : undefined
  if (deps.ai && account.user_id && ((kind !== "media" && (text || kind === "story_mention")) || audioUrl)) {
    const token = decrypt(account.access_token_enc, deps.encKey)
    const acc = { id: account.id, ig_user_id: account.ig_user_id, user_id: account.user_id }
    await answerDm({ ...deps, ai: deps.ai }, acc, token, contact.id, text, kind === "media" ? "text" : kind, { audioUrl })
  }
}

// ─── graph execution ─────────────────────────────────────────────────────

async function advance(ctx: Ctx, startId: string, expectedNode: string | null) {
  const { db } = ctx
  let id: string | undefined = startId
  let expected = expectedNode
  for (let guard = 0; id && guard < 25; guard++) {
    if (id === END_NODE) break // the flow ends here on purpose (no final DM)
    const node = findNode(ctx.graph, id)
    if (!node) return fail(ctx, `nodo inexistente: ${id}`)

    // optimistic advance: if another process already moved the run, this one stops
    const [moved] = await db.query<Run>(
      `update flow_runs set current_node = $2 where id = $1 and status = 'running'
       and current_node is not distinct from $3 returning *`,
      [ctx.run.id, node.id, expected],
    )
    if (!moved) return
    ctx.run = moved
    expected = node.id
    // history of the way through the flow: feeds the "where people stop" funnel
    await db.query(`insert into flow_run_steps (run_id, automation_id, version_id, node_id) values ($1, $2, $3, $4)`, [
      moved.id,
      moved.automation_id,
      moved.version_id,
      node.id,
    ])

    if (node.type === "check_follow") {
      const follows = await checkFollow(ctx)
      if (follows) await event(db, ctx.run, "followed")
      id = follows ? node.yes : node.no
      continue
    }

    if (node.type === "condition") {
      id = (await evaluateCondition(ctx.db, node.condition, ctx.account, ctx.contact.id)) ? node.yes : node.no
      continue
    }

    if (node.type === "actions") {
      await runActions(db, ctx.account, ctx.contact.id, node.items)
      id = node.next
      continue
    }

    if (node.type === "collect") {
      // lead capture: what the contact already gave is not asked again
      const missing = await missingLead(db, ctx.contact.id, node.fields)
      if (!missing.length) {
        // name, phone and e-mail are there: the other questions come next, one at a time
        if (await askNext(ctx, node, [])) return
        id = node.next
        continue
      }
      const sent = await send(ctx, { id: node.id, type: "send_message", text: node.text })
      if (!sent) return
      const vars = { ...ctx.run.vars, lead_asks: 1 }
      await db.query(`update flow_runs set status = 'waiting', waiting_for = 'input', vars = $2 where id = $1`, [ctx.run.id, JSON.stringify(vars)])
      return
    }

    // send_message. Without max_loops the node repeats with no limit: "until they follow".
    const loops = ctx.run.vars.loops?.[node.id] ?? 0
    if (node.max_loops && loops >= node.max_loops) {
      id = node.on_max
      continue
    }
    const sent = await send(ctx, node)
    if (!sent) return
    if (node.handoff) {
      // the person asked for the team: the AI stops answering this conversation
      await db.query(`update contacts set ai_mode = 'human', ai_handoff_reason = 'button', ai_handoff_at = now(), inbox_status = 'open' where id = $1`, [
        ctx.contact.id,
      ])
    }
    // counted after sending: a send that failed and is retried does not use up an ask
    if (node.max_loops) {
      const vars = { ...ctx.run.vars, loops: { ...ctx.run.vars.loops, [node.id]: loops + 1 } }
      await db.query(`update flow_runs set vars = $2 where id = $1`, [ctx.run.id, JSON.stringify(vars)])
      ctx.run.vars = vars
    }
    if (waitsForTap(node)) {
      await db.query(`update flow_runs set status = 'waiting', waiting_for = 'button' where id = $1`, [ctx.run.id])
      return
    }
    id = node.next
  }
  await finish(db, ctx.run.id, "done")
}

// ─── lead capture ────────────────────────────────────────────────────────

/** The requested data the contact does not have yet. */
async function missingLead(db: Db, contactId: string, fields: LeadField[]): Promise<LeadField[]> {
  const rows = await db.query<{ key: string }>(
    `select f.key from contact_field_values v join custom_fields f on f.id = v.field_id where v.contact_id = $1 and btrim(v.value) <> ''`,
    [contactId],
  )
  const have = new Set(rows.map((r) => r.key))
  return fields.filter((f) => !have.has(LEAD_FIELD_KEY[f].key))
}

async function saveLead(db: Db, accountId: string, contactId: string, lead: Lead) {
  if (Object.keys(lead).length) await seedDefaultFields(db, accountId)
  for (const [f, value] of Object.entries(lead) as [LeadField, string][]) {
    const { key, label } = LEAD_FIELD_KEY[f]
    await db.query(`insert into custom_fields (ig_account_id, key, label, type) values ($1, $2, $3, $4) on conflict do nothing`, [
      accountId,
      key,
      label,
      f === "email" ? "email" : "text",
    ])
    const [field] = await db.query<{ id: string }>(`select id from custom_fields where ig_account_id = $1 and key = $2`, [accountId, key])
    if (!field) continue
    // the person wrote it: it counts as given by them, never as guessed by the AI
    await db.query(
      `insert into contact_field_values (contact_id, field_id, value, by_ai) values ($1, $2, $3, false)
       on conflict (contact_id, field_id) do update set value = excluded.value, by_ai = false, updated_at = now()`,
      [contactId, field.id, value.slice(0, 200)],
    )
  }
}

/**
 * The person's text while a flow waits for their data. Returns true when a flow took it.
 * With everything given, the flow goes on (the material). Something missing: it asks again,
 * up to the node's limit; after that the conversation goes to the team and the run ends.
 */
async function continueCollect(deps: EngineDeps, account: Account, contact: Contact, text: string): Promise<boolean> {
  const { db } = deps
  const [run] = await db.query<Run>(
    `select * from flow_runs where contact_id = $1 and status = 'waiting' and waiting_for = 'input' order by started_at desc limit 1`,
    [contact.id],
  )
  if (!run) return false
  const [v] = await db.query<{ graph: Graph }>(`select graph from automation_versions where id = $1`, [run.version_id])
  const node = v && findNode(v.graph, run.current_node)
  if (!node || node.type !== "collect") return false
  const [claimed] = await db.query<Run>(`update flow_runs set status = 'running', waiting_for = null where id = $1 and status = 'waiting' returning *`, [run.id])
  if (!claimed) return true
  const token = decrypt(account.access_token_enc, deps.encKey)
  const ctx: Ctx = { ...deps, account, token, graph: v.graph, contact, run: claimed }
  if (claimed.vars.consent) {
    await continueConsent(ctx, node, text)
    return true
  }
  if (claimed.vars.extra) {
    await continueExtra(ctx, node, text)
    return true
  }
  await saveLead(db, account.id, contact.id, parseLead(text, node.fields))
  const missing = await missingLead(db, contact.id, node.fields)
  if (!missing.length) {
    if (node.fields.length) await event(db, claimed, "lead_captured")
    if (await askNext(ctx, node, [])) return true
    await advance(ctx, node.next, node.id)
    return true
  }
  const asks = Number(claimed.vars.lead_asks ?? 1)
  if (asks >= node.max_asks) {
    // still missing after the last reminder: a person takes it from here, the material is not sent
    await db.query(`update contacts set ai_mode = 'human', ai_handoff_reason = 'lead_incomplete', ai_handoff_at = now(), inbox_status = 'open' where id = $1`, [
      contact.id,
    ])
    await finish(db, claimed.id, "done", "lead data incomplete")
    return true
  }
  const retry = node.retry_text.replace("{missing}", missing.map((f) => node.labels[f]).join(", "))
  if (!(await send(ctx, { id: node.id, type: "send_message", text: retry }))) return true
  const vars = { ...claimed.vars, lead_asks: asks + 1 }
  await db.query(`update flow_runs set status = 'waiting', waiting_for = 'input', vars = $2 where id = $1`, [claimed.id, JSON.stringify(vars)])
  return true
}

/** After name/phone/e-mail: the e-mail consent question first, then the other questions. */
async function askNext(ctx: Ctx, node: CollectNode, skipped: string[]): Promise<boolean> {
  if (await askConsent(ctx, node, 1)) return true
  return askNextExtra(ctx, node, skipped)
}

/** Asks "can I e-mail you?" once, only when we hold an address that has not been answered about. */
async function askConsent(ctx: Ctx, node: CollectNode, asks: number): Promise<boolean> {
  if (!node.email_consent || !node.fields.includes("email")) return false
  const [c] = await ctx.db.query<{ email: string | null; email_status: string }>(`select email, email_status from contacts where id = $1`, [ctx.contact.id])
  if (!c?.email || c.email_status !== "captured") return false
  const q: SendMessageNode = {
    id: node.id,
    type: "send_message",
    text: node.email_consent.ask,
    quick_replies: [
      { id: "yes", title: node.email_consent.yes.slice(0, LIMITS.quickReplyTitle) },
      { id: "no", title: node.email_consent.no.slice(0, LIMITS.quickReplyTitle) },
    ],
    input: true,
  }
  if (!(await send(ctx, q))) return true
  const vars = { ...ctx.run.vars, consent: true, consent_asks: asks }
  await ctx.db.query(`update flow_runs set status = 'waiting', waiting_for = 'input', vars = $2 where id = $1`, [ctx.run.id, JSON.stringify(vars)])
  return true
}

/** The answer to the consent question: yes, no, or unclear (asked again, then taken as no). */
async function continueConsent(ctx: Ctx, node: CollectNode, text: string) {
  const { db } = ctx
  const c = node.email_consent
  const k = normalizeKeyword(text)
  const yes = !!c && (k === normalizeKeyword(c.yes) || ["sim", "s", "yes", "y", "si", "pode", "claro", "quero"].includes(k))
  const no = !!c && (k === normalizeKeyword(c.no) || ["nao", "n", "no", "agora nao", "nao quero"].includes(k))
  const asks = Number(ctx.run.vars.consent_asks ?? 1)
  if (!yes && !no && c && asks < 2) {
    const vars = { ...ctx.run.vars, consent_asks: asks + 1 }
    ctx.run.vars = vars
    if (!(await send(ctx, { id: node.id, type: "send_message", text: c.ask, quick_replies: [{ id: "yes", title: c.yes }, { id: "no", title: c.no }], input: true }))) return
    await db.query(`update flow_runs set status = 'waiting', waiting_for = 'input', vars = $2 where id = $1`, [ctx.run.id, JSON.stringify(vars)])
    return
  }
  // only an explicit yes counts as agreement; anything else is a no
  await db.query(`update contacts set email_status = $2, email_status_at = now() where id = $1 and email_status = 'captured'`, [ctx.contact.id, yes ? "opted_in" : "declined"])
  const vars = { ...ctx.run.vars, consent: undefined, consent_asks: undefined }
  await db.query(`update flow_runs set vars = $2 where id = $1`, [ctx.run.id, JSON.stringify(vars)])
  ctx.run.vars = vars
  if (await askNextExtra(ctx, node, ctx.run.vars.skipped ?? [])) return
  await advance(ctx, node.next, node.id)
}

/** The next question about another field the contact has not answered, or null. */
async function pendingExtra(ctx: Ctx, node: CollectNode, skipped: string[]) {
  for (const e of node.extras ?? []) {
    if (skipped.includes(e.field)) continue
    const [def] = await ctx.db.query<{ id: string; key: string; label: string; type: string; options: string[] | null }>(
      `select id, key, label, type, options from custom_fields where ig_account_id = $1 and key = $2`,
      [ctx.account.id, e.field],
    )
    if (!def) continue // the owner deleted the field: the question is skipped
    const [has] = await ctx.db.query(`select 1 from contact_field_values where contact_id = $1 and field_id = $2 and btrim(value) <> ''`, [ctx.contact.id, def.id])
    if (!has) return { e, def }
  }
  return null
}

/**
 * Asks the next extra question and waits for the answer. Returns true when the run stopped
 * (a question went out, or sending failed and is handled), false when there is nothing left to ask.
 */
async function askNextExtra(ctx: Ctx, node: CollectNode, skipped: string[], asks = 1): Promise<boolean> {
  const next = await pendingExtra(ctx, node, skipped)
  if (!next) return false
  const { e, def } = next
  const quick: { id: string; title: string }[] = []
  if (def.type === "choice") for (const [i, o] of (def.options ?? []).slice(0, 10).entries()) quick.push({ id: `o${i}`, title: o.slice(0, LIMITS.quickReplyTitle) })
  if (e.optional) quick.push({ id: "skip", title: (node.skip_label || "Pular").slice(0, LIMITS.quickReplyTitle) })
  const question: SendMessageNode = { id: node.id, type: "send_message", text: e.ask.trim() || `${def.label}?`, ...(quick.length ? { quick_replies: quick, input: true } : {}) }
  if (!(await send(ctx, question))) return true
  const vars = { ...ctx.run.vars, extra: e.field, extra_asks: asks, skipped }
  await ctx.db.query(`update flow_runs set status = 'waiting', waiting_for = 'input', vars = $2 where id = $1`, [ctx.run.id, JSON.stringify(vars)])
  return true
}

/** The answer to an extra question: save it, skip it, or ask again; at the limit a person takes over. */
async function continueExtra(ctx: Ctx, node: CollectNode, text: string) {
  const { db } = ctx
  const key = String(ctx.run.vars.extra)
  const skipped = ctx.run.vars.skipped ?? []
  const e = node.extras?.find((x) => x.field === key)
  const [def] = await db.query<{ id: string; type: string; options: string[] | null }>(`select id, type, options from custom_fields where ig_account_id = $1 and key = $2`, [
    ctx.account.id,
    key,
  ])
  const done = async (skippedNow: string[]) => {
    const vars = { ...ctx.run.vars, extra: undefined, extra_asks: undefined, skipped: skippedNow }
    await db.query(`update flow_runs set vars = $2 where id = $1`, [ctx.run.id, JSON.stringify(vars)])
    ctx.run.vars = vars
    if (await askNextExtra(ctx, node, skippedNow)) return
    await event(db, ctx.run, "lead_captured")
    await advance(ctx, node.next, node.id)
  }
  if (!e || !def) return done(skipped) // the question no longer exists
  if (e.optional && isSkip(text, node.skip_label)) return done([...skipped, key])
  const value = parseAnswer(def, text)
  if (value) {
    // the person wrote it: it counts as given by them
    await db.query(
      `insert into contact_field_values (contact_id, field_id, value, by_ai) values ($1, $2, $3, false)
       on conflict (contact_id, field_id) do update set value = excluded.value, by_ai = false, updated_at = now()`,
      [ctx.contact.id, def.id, value],
    )
    return done(skipped)
  }
  const asks = Number(ctx.run.vars.extra_asks ?? 1)
  if (asks >= node.max_asks) {
    await db.query(`update contacts set ai_mode = 'human', ai_handoff_reason = 'lead_incomplete', ai_handoff_at = now(), inbox_status = 'open' where id = $1`, [ctx.contact.id])
    await finish(db, ctx.run.id, "done", "lead data incomplete")
    return
  }
  const label = (await db.query<{ label: string }>(`select label from custom_fields where id = $1`, [def.id]))[0]?.label ?? key
  const retry = (node.retry_text || "{missing}").replace("{missing}", label)
  if (!(await send(ctx, { id: node.id, type: "send_message", text: retry }))) return
  const vars = { ...ctx.run.vars, extra_asks: asks + 1 }
  await db.query(`update flow_runs set status = 'waiting', waiting_for = 'input', vars = $2 where id = $1`, [ctx.run.id, JSON.stringify(vars)])
}

async function send(ctx: Ctx, node: SendMessageNode): Promise<boolean> {
  const { db, ig } = ctx
  const now = (ctx.now ?? (() => new Date()))()
  let recipient: IgRecipient
  if (node.private_reply) {
    const [ce] = await db.query<{ comment_id: string; created_at: Date }>(
      `select comment_id, created_at from comment_events where id = $1`,
      [ctx.run.comment_event_id],
    )
    if (!ce) return fail(ctx, "private reply without a comment")
    if (now.getTime() - ce.created_at.getTime() > PRIVATE_REPLY_MS) return expire(ctx, "more than 7 days have passed since the comment")
    recipient = { comment_id: ce.comment_id }
  } else {
    const [c] = await db.query<Contact>(`select id, igsid, last_inbound_at from contacts where id = $1`, [ctx.contact.id])
    if (!c.last_inbound_at || now.getTime() - c.last_inbound_at.getTime() > WINDOW_MS) {
      return expire(ctx, "the 24 h window is closed")
    }
    recipient = { id: c.igsid }
  }

  const profileUrl = ctx.account.platform === "facebook" ? `https://www.facebook.com/${ctx.account.ig_user_id}` : undefined
  const message = toIgMessage(node, ctx.run.id, ctx.account.username, profileUrl)
  try {
    const res = await ig.sendMessage(ctx.token, ctx.account.ig_user_id, recipient, message)
    await db.query(
      `insert into messages (contact_id, direction, mid, kind, body, sent_by, run_id)
       values ($1, 'out', $2, $3, $4, 'bot', $5) on conflict do nothing`,
      [ctx.contact.id, res.message_id ?? null, node.private_reply ? "private_reply" : "template", JSON.stringify(message), ctx.run.id],
    )
    await db.query(`update contacts set last_message_at = now() where id = $1`, [ctx.contact.id])
    if (node.private_reply) {
      await db.query(`update comment_events set status = 'replied', private_reply_mid = $2 where id = $1`, [
        ctx.run.comment_event_id,
        res.message_id ?? null,
      ])
    }
    if (ctx.run.attempts) {
      await db.query(`update flow_runs set attempts = 0, error = null where id = $1`, [ctx.run.id])
      ctx.run.attempts = 0
    }
    if (node.step) await event(db, ctx.run, node.step)
    ctx.log?.("sent", { node: node.id, to: node.private_reply ? "comentario" : "dm", mid: res.message_id })
    return true
  } catch (e) {
    const err = e instanceof IgError ? { message: e.message, code: e.code, status: e.status } : { message: String(e) }
    // Meta limit, a brief outage or network: retried later instead of losing the person
    const attempts = ctx.run.attempts ?? 0
    if (isTransient(e) && attempts < RETRY_DELAYS_MIN.length) {
      const resumeAt = new Date(now.getTime() + RETRY_DELAYS_MIN[attempts] * 60_000)
      await db.query(
        `update flow_runs set status = 'waiting', waiting_for = 'time', resume_at = $2, attempts = attempts + 1,
         error = $3 where id = $1`,
        [ctx.run.id, resumeAt, JSON.stringify({ ...err, retry: attempts + 1 })],
      )
      ctx.log?.("send postponed", { run: ctx.run.id, node: node.id, retry: attempts + 1, at: resumeAt.toISOString(), error: err.message })
      return false
    }
    await db.query(
      `insert into messages (contact_id, direction, kind, body, sent_by, run_id, error) values ($1, 'out', $2, $3, 'bot', $4, $5)`,
      [ctx.contact.id, node.private_reply ? "private_reply" : "template", JSON.stringify(message), ctx.run.id, JSON.stringify(err)],
    )
    if (node.private_reply) {
      await db.query(`update comment_events set status = 'failed', error = $2 where id = $1`, [ctx.run.comment_event_id, JSON.stringify(err)])
    }
    if (e instanceof IgError && e.tokenInvalid) {
      await db.query(`update ig_accounts set status = 'expired' where id = $1`, [ctx.account.id])
    }
    await event(db, ctx.run, "failed")
    return fail(ctx, err.message)
  }
}

async function checkFollow(ctx: Ctx): Promise<boolean> {
  try {
    const p = await ctx.ig.getProfile(ctx.token, ctx.contact.igsid)
    const follows = Boolean(p.is_user_follow_business)
    await ctx.db.query(
      `update contacts set follows_business = $2, follows_checked_at = now(),
       username = coalesce($3, username), name = coalesce($4, name) where id = $1`,
      [ctx.contact.id, follows, p.username ?? null, p.name ?? null],
    )
    return follows
  } catch (e) {
    // when it cannot be checked, it is treated as "does not follow": the retry limit prevents a loop
    ctx.log?.("follow check failed", { contact: ctx.contact.id, error: String(e) })
    return false
  }
}

// ─── helpers ─────────────────────────────────────────────────────────────

async function upsertContact(db: Db, accountId: string, igsid: string, username?: string, o: { inbound?: boolean } = {}) {
  const [c] = await db.query<Contact>(
    `insert into contacts (ig_account_id, igsid, username, opted_in, last_inbound_at)
     values ($1, $2, $3, $4, case when $4 then now() end)
     on conflict (ig_account_id, igsid) do update set
       username = coalesce(excluded.username, contacts.username),
       opted_in = contacts.opted_in or excluded.opted_in,
       last_inbound_at = case when $4 then now() else contacts.last_inbound_at end,
       last_message_at = case when $4 then now() else contacts.last_message_at end,
       unread_count = contacts.unread_count + case when $4 then 1 else 0 end,
       -- if they write in a closed inbox conversation, it opens again
       inbox_status = case when $4 then 'open' else contacts.inbox_status end
     returning id, igsid, last_inbound_at`,
    [accountId, igsid, username ?? null, Boolean(o.inbound)],
  )
  return c
}

async function event(db: Db, run: Run, step: string) {
  await db.query(`insert into automation_events (automation_id, contact_id, run_id, step) values ($1, $2, $3, $4)`, [
    run.automation_id,
    run.contact_id,
    run.id,
    step,
  ])
}

async function finish(db: Db, runId: string, status: "done" | "expired" | "failed", error?: string) {
  await db.query(
    `update flow_runs set status = $2, finished_at = now(), waiting_for = null, error = $3 where id = $1`,
    [runId, status, error ? JSON.stringify({ message: error }) : null],
  )
}

async function fail(ctx: Ctx, why: string): Promise<false> {
  ctx.log?.("run failed", { run: ctx.run.id, why })
  await finish(ctx.db, ctx.run.id, "failed", why)
  return false
}

async function expire(ctx: Ctx, why: string): Promise<false> {
  await finish(ctx.db, ctx.run.id, "expired", why)
  return false
}

/** Runs with a postponed send whose time has come: they resume at the same node. */
export async function resumeDueRuns(deps: EngineDeps, limit = 10): Promise<number> {
  const { db } = deps
  const now = (deps.now ?? (() => new Date()))()
  let n = 0
  for (; n < limit; n++) {
    const [run] = await db.query<Run>(
      `update flow_runs set status = 'running', waiting_for = null, resume_at = null
       where id = (select id from flow_runs where status = 'waiting' and waiting_for = 'time' and resume_at <= $1
                     and not exists (select 1 from contacts c join account_switches s on s.ig_account_id = c.ig_account_id
                                     where c.id = flow_runs.contact_id and s.module = 'automation' and not s.enabled)
                   order by resume_at limit 1 for update skip locked)
       returning *`,
      [now],
    )
    if (!run) break
    try {
      const [row] = await db.query<Account & { graph: Graph; contact_igsid: string; last_inbound_at: Date | null }>(
        `select a.id, a.ig_user_id, a.username, a.access_token_enc, a.status, a.platform, a.user_id, v.graph,
                c.igsid as contact_igsid, c.last_inbound_at
         from contacts c join ig_accounts a on a.id = c.ig_account_id
         join automation_versions v on v.id = $2
         where c.id = $1`,
        [run.contact_id, run.version_id],
      )
      if (!row || row.status !== "ok") {
        await finish(db, run.id, "failed", "unknown or inactive account")
        continue
      }
      const account: Account = {
        id: row.id,
        ig_user_id: row.ig_user_id,
        username: row.username,
        access_token_enc: row.access_token_enc,
        status: row.status,
        platform: row.platform,
        user_id: row.user_id,
      }
      const d = forAccount(deps, account)
      const token = decrypt(account.access_token_enc, deps.encKey)
      const contact: Contact = { id: run.contact_id, igsid: row.contact_igsid, last_inbound_at: row.last_inbound_at }
      deps.log?.("retry", { run: run.id, node: run.current_node, attempt: run.attempts })
      await advance({ ...d, account, token, graph: row.graph, contact, run }, run.current_node ?? row.graph.start, run.current_node)
      await publicReplyAfterRetry(d, token, run)
    } catch (e) {
      deps.log?.("retry failed", { run: run.id, error: String(e) })
      await finish(db, run.id, "failed", String(e))
    }
  }
  return n
}

/** If the first DM went out on a retry, the pending public reply goes out now. */
async function publicReplyAfterRetry(deps: EngineDeps, token: string, run: Run) {
  if (!run.comment_event_id) return
  const [ce] = await deps.db.query<{ comment_id: string; status: string; public_reply_id: string | null; trigger_id: string | null }>(
    `select comment_id, status, public_reply_id, trigger_id from comment_events where id = $1`,
    [run.comment_event_id],
  )
  if (!ce || ce.status !== "replied" || ce.public_reply_id || !ce.trigger_id) return
  const [replied] = await deps.db.query(`select 1 from automation_events where run_id = $1 and step = 'public_replied'`, [run.id])
  if (replied) return
  const [trigger] = await deps.db.query<Trigger>(`select * from triggers where id = $1`, [ce.trigger_id])
  if (trigger) await publicReply(deps, token, run.comment_event_id, ce.comment_id, trigger, run)
}

/** Runs waiting for a tap or for the data asked, whose window has closed, every 10 minutes. */
export async function expireStaleRuns(db: Db): Promise<number> {
  const rows = await db.query(
    `update flow_runs r set status = 'expired', finished_at = now(), waiting_for = null,
       error = '{"message":"the window closed while waiting for a tap"}'
     from contacts c
     where c.id = r.contact_id and r.status = 'waiting' and r.waiting_for in ('button', 'input')
       and r.started_at < now() - interval '7 days'
       and (c.last_inbound_at is null or c.last_inbound_at < now() - interval '24 hours')
     returning r.id`,
  )
  return rows.length
}
