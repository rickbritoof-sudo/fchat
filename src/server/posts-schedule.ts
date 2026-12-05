// Posts panel, phase 4: scheduling. The owner approves a post, then it is scheduled for a date
// and time (America/Sao_Paulo when no offset is given). The worker (runCycle, also run by
// /api/cron) publishes due posts through publishNow, so it follows exactly the same rules as a
// click: the owner's approval and the account's switches are checked again at that moment.
//   - never early: only posts whose scheduled time has come
//   - publishing switch (or posts switch) off at that moment: the post stays 'scheduled', never
//     'failed', and goes out after the owner turns it on
//   - a failed attempt is retried by the worker at most 2 more times (3 attempts), 5 minutes
//     apart, then it stays 'failed' with Meta's reason for the owner to decide
//   - Meta's rate limit or a Reel still processing are not failures: the post waits

import type { Db } from "./db"
import { audit, type Actor } from "./coordinator-agents"
import { publishesVia } from "./instagram-publish"
import { canPublishToPage } from "./facebook-publish"
import { canPublishToThreads } from "./threads-publish"
import { publishNow, type PublishDeps } from "./posts-publish"
import { publishGate } from "./switches"
import { getPost, postView, type PostRow } from "./social-posts"

export const MAX_AUTO_ATTEMPTS = 3
export const RETRY_AFTER_MINUTES = 5
const SP_OFFSET = "-03:00" // America/Sao_Paulo has had no daylight saving time since 2019

export type WriteError = { ok: false; status: number; code: string; message: string }
const bad = (message: string, code = "validation", status = 422): WriteError => ({ ok: false, status, code, message })

/** "2026-12-10T15:00" means 15:00 in Brasília; with Z or an offset it is taken as written. */
export function parseScheduledAt(raw: unknown, now: Date): { ok: true; at: Date } | WriteError {
  if (typeof raw !== "string" || !raw.trim()) return bad("scheduledAt is required: a date and time like 2026-12-10T15:00:00-03:00 (Brasília time when no offset is given)")
  const s = raw.trim()
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/i.test(s)
  if (!hasZone && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(s)) return bad("scheduledAt is a date and time like 2026-12-10T15:00:00-03:00")
  const d = new Date(hasZone ? s : `${s.length === 16 ? `${s}:00` : s}${SP_OFFSET}`)
  if (Number.isNaN(d.getTime())) return bad("scheduledAt is not a valid date and time")
  if (d.getTime() <= now.getTime()) return bad("scheduledAt must be in the future")
  return { ok: true, at: d }
}

const view = (p: PostRow) => ({ status: p.status, scheduledAt: p.scheduled_at?.toISOString() ?? null })

/** approved (or failed after an approval) -> scheduled. Needs the owner's approval and the switches ON now. */
export async function schedulePost(db: Db, actor: Actor, accountId: string, postId: string, raw: unknown, now = new Date()) {
  const p = await getPost(db, actor.userId, accountId, postId)
  if (!p) return bad("post not found", "not_found", 404)
  if (p.status === "published") return bad("this post is already published", "invalid_state", 409)
  if (p.status === "scheduled") return bad("this post is already scheduled: cancel the schedule first (POST .../cancel-schedule)", "invalid_state", 409)
  if (!p.approved_at || !["approved", "failed"].includes(p.status)) return bad("scheduling needs the owner's approval of this post first (POST .../approve)", "not_approved")
  const t = parseScheduledAt(raw ?? p.scheduled_at?.toISOString(), now)
  if (!t.ok) return t
  const gate = await publishGate(db, accountId, "post")
  if (gate) return bad(gate.message, gate.code)
  const [acc] = await db.query<{ platform: string; scopes: string[] }>(`select platform, scopes from ig_accounts where id = $1 and user_id = $2`, [accountId, actor.userId])
  if (!acc || (!publishesVia(acc.platform) && acc.platform !== "threads")) return bad("this account kind does not publish posts", "unsupported_platform")
  if (acc.platform === "facebook" && !canPublishToPage(acc.scopes)) return bad("this Page has no permission to publish: the owner reconnects it and keeps pages_manage_posts ticked", "missing_permission")
  if (acc.platform === "threads" && !canPublishToThreads(acc.scopes)) return bad("this Threads profile has no permission to publish (threads_content_publish): the owner reconnects it and accepts every permission", "missing_permission")
  const [done] = await db.query<{ id: string }>(
    `update social_posts set status = 'scheduled', scheduled_at = $4, attempts = 0, error = null, updated_at = now()
     where id = $1 and user_id = $2 and ig_account_id = $3 and status in ('approved', 'failed') and approved_at is not null returning id`,
    [postId, actor.userId, accountId, t.at],
  )
  if (!done) return bad("the post changed a moment ago: read it again", "invalid_state", 409)
  const after = (await getPost(db, actor.userId, accountId, postId))!
  await audit(db, actor, { action: "post.schedule", targetType: "post", targetId: postId, before: view(p), after: view(after), confirmed: true })
  return { ok: true as const, post: postView(after) }
}

/** scheduled -> approved. The draft and its approval stay. */
export async function cancelSchedule(db: Db, actor: Actor, accountId: string, postId: string) {
  const p = await getPost(db, actor.userId, accountId, postId)
  if (!p) return bad("post not found", "not_found", 404)
  if (p.status !== "scheduled") return bad(`only a scheduled post has a schedule to cancel (this post is ${p.status})`, "invalid_state", 409)
  const [done] = await db.query<{ id: string }>(
    `update social_posts set status = 'approved', scheduled_at = null, updated_at = now() where id = $1 and user_id = $2 and ig_account_id = $3 and status = 'scheduled' returning id`,
    [postId, actor.userId, accountId],
  )
  if (!done) return bad("the post changed a moment ago (it may be publishing now): read it again", "invalid_state", 409)
  const after = (await getPost(db, actor.userId, accountId, postId))!
  await audit(db, actor, { action: "post.cancel_schedule", targetType: "post", targetId: postId, before: view(p), after: view(after), confirmed: true })
  return { ok: true as const, post: postView(after) }
}

/**
 * Called by the worker every cycle. Publishes due scheduled posts in the order of their
 * scheduled time, one account's switches at a time. Returns how many were handled.
 */
export async function runScheduledPosts(d: PublishDeps, limit = 5): Promise<number> {
  const { db } = d
  const now = (d.now ?? (() => new Date()))()
  const due = await db.query<{ id: string; user_id: string; ig_account_id: string }>(
    `select id, user_id, ig_account_id from social_posts
     where status = 'scheduled' and approved_at is not null and scheduled_at <= $1
       and (error is null or updated_at < $1::timestamptz - make_interval(mins => $2))
     order by scheduled_at, created_at limit $3`,
    [now, RETRY_AFTER_MINUTES, limit],
  )
  let n = 0
  for (const p of due) {
    // switches at the moment of publishing: off = the post just waits, it never becomes 'failed'
    if (await publishGate(db, p.ig_account_id, "post")) continue
    const actor: Actor = { userId: p.user_id, keyId: null, keyName: "scheduler" }
    const r = await publishNow(d, actor, p.ig_account_id, p.id)
    n++
    if (r.status === 200 || r.status === 202 || r.status === 429) continue
    // a failure: try again later unless it already used its attempts
    const cur = await getPost(db, p.user_id, p.ig_account_id, p.id)
    if (cur?.status === "failed" && cur.attempts < MAX_AUTO_ATTEMPTS && r.status !== 422) {
      await db.query(`update social_posts set status = 'scheduled', updated_at = $2 where id = $1 and status = 'failed'`, [p.id, now])
    }
  }
  return n
}
