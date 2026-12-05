// Posts panel, phase 2: draft, approve, delete. Shared by the dashboard and the Coordinator
// API. A post is born a draft (never published), only the owner's yes approves it, and
// approving does not publish. Every change is written to coordinator_audit.
// Media is always a public link (never an uploaded file). What Meta can only judge by
// looking at the file (size, duration, resolution) is checked when publishing (phase 3).

import type { Db } from "./db"
import { randomUUID } from "node:crypto"
import { isOn } from "./switches"
import { audit, type Actor } from "./coordinator-agents"
import { THREADS_LIMITS } from "./threads"
import { THREADS_IMAGE_EXT } from "./threads-publish"
import { getPost, POST_TYPES, postView, type PostRow } from "./social-posts"

export const CAPTION_MAX = 2200 // Instagram's limit
export const HASHTAGS_MAX = 30 // Instagram's limit per post
export const CAROUSEL_MIN = 2
export const CAROUSEL_MAX = 10
const IMAGE_EXT = ["jpg", "jpeg"] // the Instagram API publishes feed images as JPEG only
const VIDEO_EXT = ["mp4", "mov"]

export type PostInput = { type: string; mediaUrls: string[]; caption: string; hashtags: string; firstComment: string | null; scheduledAt: Date | null }
export type WriteError = { ok: false; status: number; code: string; message: string }
const bad = (message: string, code = "validation", status = 422): WriteError => ({ ok: false, status, code, message })

function publicUrl(raw: unknown): URL | null {
  if (typeof raw !== "string" || raw.length > 2000) return null
  let u: URL
  try {
    u = new URL(raw.trim())
  } catch {
    return null
  }
  if (u.protocol !== "https:" || u.username || u.password) return null
  const h = u.hostname.toLowerCase()
  if (!h.includes(".") || h === "localhost" || h.endsWith(".local") || h.endsWith(".internal") || /^\d+\.\d+\.\d+\.\d+$/.test(h) || h.startsWith("[")) return null
  return u
}

const extOf = (u: URL) => /\.([a-z0-9]{2,4})$/i.exec(u.pathname)?.[1].toLowerCase() ?? null

/** The hashtags as one text. Accepts "#a #b" or ["#a","b"]; only what was written, nothing added. */
function cleanHashtags(raw: unknown): string | WriteError {
  if (raw == null || raw === "") return ""
  const parts = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/\s+/) : null
  if (!parts || parts.some((p) => typeof p !== "string")) return bad("hashtags is a text like \"#a #b\" or a list of texts")
  const tags = (parts as string[]).map((p) => p.trim()).filter(Boolean).map((p) => (p.startsWith("#") ? p : `#${p}`))
  if (tags.some((t) => !/^#[\p{L}\p{N}_]{1,100}$/u.test(t))) return bad("each hashtag is letters, numbers or _ (no spaces or symbols)")
  if (tags.length > HASHTAGS_MAX) return bad(`at most ${HASHTAGS_MAX} hashtags`)
  return tags.join(" ")
}

/** Kinds of post each kind of account takes. A text post exists only on Facebook Pages; a carousel only on Instagram. */
export const TYPES_BY_PLATFORM: Record<"instagram" | "facebook" | "threads", readonly string[]> = {
  instagram: ["image", "video", "reel", "carousel"],
  facebook: ["text", "image", "video", "reel"],
  threads: ["text", "image", "video"],
}
const KIND_NAME = { instagram: "Instagram", facebook: "Facebook Page", threads: "Threads" } as const
const THREADS_CAPTION_MAX = THREADS_LIMITS.textChars
const FB_CAPTION_MAX = 63206 // a Page post's text limit
const FB_IMAGE_EXT = ["jpg", "jpeg", "png", "gif"]

export function validatePost(raw: unknown, now = new Date(), platform: string = "instagram"): { ok: true; value: PostInput } | WriteError {
  const fb = platform === "facebook"
  const kind: "instagram" | "facebook" | "threads" = platform === "threads" ? "threads" : fb ? "facebook" : "instagram"
  const b = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (!b) return bad("the body is a JSON object")
  if (typeof b.type !== "string" || !(POST_TYPES as readonly string[]).includes(b.type)) return bad(`type is one of ${POST_TYPES.join(", ")}`)
  const type = b.type
  if (!TYPES_BY_PLATFORM[kind].includes(type)) return bad(`a ${KIND_NAME[kind]} account takes: ${TYPES_BY_PLATFORM[kind].join(", ")}`)
  const captionMax = kind === "threads" ? THREADS_CAPTION_MAX : fb ? FB_CAPTION_MAX : CAPTION_MAX
  const urls = Array.isArray(b.mediaUrls) ? b.mediaUrls : typeof b.mediaUrl === "string" ? [b.mediaUrl] : null
  if (type === "text") {
    if (urls && urls.length) return bad("a text post has no media")
  } else if (!urls || !urls.length) return bad("mediaUrls is required: public https links of the image or video (files are never uploaded here)")
  const need = type === "carousel" ? null : 1
  if (need && urls && urls.length !== need) return bad(`a ${type} has exactly one media link`)
  if (type === "carousel" && urls && (urls.length < CAROUSEL_MIN || urls.length > CAROUSEL_MAX)) return bad(`a carousel has ${CAROUSEL_MIN} to ${CAROUSEL_MAX} items`)
  const clean: string[] = []
  for (const [i, raw1] of (urls ?? []).entries()) {
    const u = publicUrl(raw1)
    if (!u) return bad(`media ${i + 1} is not a public https link`)
    const ext = extOf(u)
    const allowed = type === "image" ? (kind === "threads" ? THREADS_IMAGE_EXT : fb ? FB_IMAGE_EXT : IMAGE_EXT) : type === "video" || type === "reel" ? VIDEO_EXT : [...IMAGE_EXT, ...VIDEO_EXT]
    if (ext && !allowed.includes(ext)) return bad(`media ${i + 1}: .${ext} is not accepted for a ${type} (use ${allowed.join(", ")})`)
    clean.push(u.toString())
  }
  const caption = b.caption == null ? "" : b.caption
  if (typeof caption !== "string") return bad("caption is a text")
  const hashtags = cleanHashtags(b.hashtags)
  if (typeof hashtags !== "string") return hashtags
  if (type === "text" && !caption.trim() && !hashtags) return bad("a text post needs a caption (the text of the post)")
  if ([caption.trim(), hashtags].filter(Boolean).join("\n\n").length > captionMax) return bad(`caption and hashtags together are at most ${captionMax} characters`)
  if ((caption.match(/#[\p{L}\p{N}_]+/gu) ?? []).length + (hashtags ? hashtags.split(" ").length : 0) > HASHTAGS_MAX) return bad(`at most ${HASHTAGS_MAX} hashtags in total`)
  let firstComment: string | null = null
  if (b.firstComment != null && b.firstComment !== "") {
    if (typeof b.firstComment !== "string" || b.firstComment.length > (kind === "threads" ? THREADS_CAPTION_MAX : CAPTION_MAX)) return bad(`firstComment is a text of at most ${kind === "threads" ? THREADS_CAPTION_MAX : CAPTION_MAX} characters`)
    firstComment = b.firstComment.trim() || null
  }
  let scheduledAt: Date | null = null
  if (b.scheduledAt != null && b.scheduledAt !== "") {
    const d = typeof b.scheduledAt === "string" ? new Date(b.scheduledAt) : null
    if (!d || Number.isNaN(d.getTime())) return bad("scheduledAt is a date and time like 2026-12-10T15:00:00-03:00")
    if (d.getTime() <= now.getTime()) return bad("scheduledAt must be in the future")
    scheduledAt = d
  }
  return { ok: true, value: { type, mediaUrls: clean, caption: caption.trim(), hashtags, firstComment, scheduledAt } }
}

const auditView = (p: PostRow) => ({ status: p.status, type: p.type, media: p.media_urls.length, scheduledAt: p.scheduled_at?.toISOString() ?? null })

/**
 * Creates a draft. scheduledAt is only remembered; nothing is scheduled until the owner
 * approves and the schedule step runs (phase 4).
 */
export async function createDraft(db: Db, actor: Actor, accountId: string, raw: unknown, o: { createdBy: "panel" | "coordinator"; now?: Date; groupId?: string }) {
  const [acc] = await db.query<{ platform: string }>(`select platform from ig_accounts where id = $1 and user_id = $2`, [accountId, actor.userId])
  if (!acc) return bad("account not found", "not_found", 404)
  const v = validatePost(raw, o.now, acc.platform)
  if (!v.ok) return v
  const i = v.value
  const [row] = await db.query<{ id: string }>(
    `insert into social_posts (user_id, ig_account_id, type, media_urls, caption, hashtags, first_comment, scheduled_at, created_by, group_id)
     values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10) returning id`,
    [actor.userId, accountId, i.type, JSON.stringify(i.mediaUrls), i.caption, i.hashtags, i.firstComment, i.scheduledAt, o.createdBy, o.groupId ?? null],
  )
  const p = (await getPost(db, actor.userId, accountId, row.id))!
  await audit(db, actor, { action: "post.create", targetType: "post", targetId: p.id, after: { accountId, groupId: o.groupId ?? null, ...auditView(p) } })
  return { ok: true as const, post: postView(p) }
}

/** draft -> approved. Only the owner's yes (checked by the caller). Does not publish. */
export async function approvePost(db: Db, actor: Actor, accountId: string, postId: string) {
  const p = await getPost(db, actor.userId, accountId, postId)
  if (!p) return bad("post not found", "not_found", 404)
  if (p.status !== "draft") return bad(`only a draft is approved (this post is ${p.status})`, "invalid_state", 409)
  const [done] = await db.query<{ id: string }>(
    `update social_posts set status = 'approved', approved_by = $4, approved_at = now(), updated_at = now()
     where id = $1 and user_id = $2 and ig_account_id = $3 and status = 'draft' returning id`,
    [postId, actor.userId, accountId, actor.keyName],
  )
  if (!done) return bad("the post changed a moment ago: read it again", "invalid_state", 409)
  const after = (await getPost(db, actor.userId, accountId, postId))!
  await audit(db, actor, { action: "post.approve", targetType: "post", targetId: postId, before: auditView(p), after: auditView(after), confirmed: true })
  return { ok: true as const, post: postView(after) }
}

/** Deletes a draft, approved, scheduled or failed post. A published one is never deleted here. */
export async function deletePost(db: Db, actor: Actor, accountId: string, postId: string) {
  const p = await getPost(db, actor.userId, accountId, postId)
  if (!p) return bad("post not found", "not_found", 404)
  if (p.status === "published") return bad("a published post stays on the network: it is not deleted from here", "invalid_state", 422)
  await db.query(`delete from social_posts where id = $1 and user_id = $2 and ig_account_id = $3`, [postId, actor.userId, accountId])
  await audit(db, actor, { action: "post.delete", targetType: "post", targetId: postId, before: auditView(p) })
  return { ok: true as const }
}

export type DestinationResult = { accountId: string; platform: string | null; ok: boolean; error?: string }

/**
 * One draft for several destinations (the account in the path plus `destinations`). Each
 * destination gets its own row, checked by the rules of its own kind of account, with its own
 * approval, publish, status and error: publishing one never publishes another. A destination
 * is accepted only when its own posts and publishing switches are on and it is the owner's.
 * Everything is checked first: if one destination is refused nothing is created, and the
 * answer says which one and why. Whether Instagram shares to Threads by itself is never
 * assumed: Threads gets a post only when it is listed here.
 */
export async function createDraftGroup(db: Db, actor: Actor, accountId: string, destinationIds: unknown, raw: unknown, o: { createdBy: "panel" | "coordinator"; now?: Date }) {
  if (!Array.isArray(destinationIds) || destinationIds.some((x) => typeof x !== "string")) return bad("destinations is a list of account ids")
  const ids = [...new Set([accountId, ...(destinationIds as string[])])]
  if (ids.length > 5) return bad("at most 5 destinations")
  const results: DestinationResult[] = []
  for (const id of ids) {
    const [acc] = /^[0-9a-f-]{36}$/i.test(id) ? await db.query<{ platform: string }>(`select platform from ig_accounts where id = $1 and user_id = $2 and status <> 'disconnected'`, [id, actor.userId]) : []
    if (!acc) { results.push({ accountId: id, platform: null, ok: false, error: "account not found" }); continue }
    if (acc.platform === "whatsapp") { results.push({ accountId: id, platform: acc.platform, ok: false, error: "this account kind does not publish posts" }); continue }
    if (!(await isOn(db, id, "posts")) || !(await isOn(db, id, "publishing"))) { results.push({ accountId: id, platform: acc.platform, ok: false, error: "destination_disabled: its posts and publishing switches must both be on" }); continue }
    const v = validatePost(raw, o.now, acc.platform)
    results.push(v.ok ? { accountId: id, platform: acc.platform, ok: true } : { accountId: id, platform: acc.platform, ok: false, error: v.message })
  }
  if (results.some((r) => !r.ok)) return { ...bad("a destination was refused, nothing was created", "validation", 422), destinations: results }
  const groupId = randomUUID()
  const posts = []
  for (const id of ids) {
    const r = await createDraft(db, actor, id, raw, { ...o, groupId })
    if (!r.ok) return { ...r, destinations: results }
    posts.push(r.post)
  }
  return { ok: true as const, groupId, posts }
}
