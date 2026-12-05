// Keyword triggers on Threads (phase 6b). Threads has NO direct messages in its API, so a
// trigger answers in PUBLIC, under the person's reply, with the owner's text (usually with the
// link). Order of every step, nothing skips one:
//   1. the trigger exists for THIS account, is active and was approved by the owner
//      (changing it takes the approval away; only the owner's yes turns it on)
//   2. the account's `automation` switch is on and it holds threads_manage_replies
//   3. the reply is someone else's, under one of our posts, at most 24 h old
//   4. one public answer per person, per post, per trigger (a unique index claims it before sending)
//   5. at most REPLIES_PER_HOUR public replies per account per hour
// A failure keeps the reply as 'failed' with the reason and never stops the others.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { audit, type Actor } from "./coordinator-agents"
import { isOn } from "./switches"
import { matchesKeyword } from "@/lib/keywords"
import { captureThreadsLead, matchedKeyword } from "./contact-origin"
import { THREADS_LIMITS, threadsLacksReplyScopes } from "./threads"
import { replyOnThreads, threadsPublisher } from "./threads-publish"
import type { InstagramPublisher } from "./instagram-publish"

export const REPLIES_PER_HOUR = 60
export const MAX_REPLY_AGE_HOURS = 24
export const REPLIES_PER_CYCLE = 10
/** The reason kept on a reply no trigger took (the auto-reply of phase 6c picks these up). */
export const NO_TRIGGER = "no trigger matched"

export type WriteError = { ok: false; status: number; code: string; message: string }
const bad = (message: string, code = "validation", status = 422): WriteError => ({ ok: false, status, code, message })

export type TriggerRow = {
  id: string
  ig_account_id: string
  name: string
  keywords_include: string[]
  keywords_exclude: string[]
  post_scope: "all" | "specific"
  media_ids: string[]
  reply_text: string
  is_active: boolean
  approved_by: string | null
  approved_at: Date | null
  created_by: string
  created_at: Date
}

const COLS = "id, ig_account_id, name, keywords_include, keywords_exclude, post_scope, media_ids, reply_text, is_active, approved_by, approved_at, created_by, created_at"

export const triggerView = (t: TriggerRow) => ({
  id: t.id,
  accountId: t.ig_account_id,
  name: t.name,
  keywordsInclude: t.keywords_include,
  keywordsExclude: t.keywords_exclude,
  postScope: t.post_scope,
  mediaIds: t.media_ids,
  replyText: t.reply_text,
  active: t.is_active,
  approvedBy: t.approved_by,
  approvedAt: t.approved_at?.toISOString() ?? null,
  createdBy: t.created_by,
  createdAt: t.created_at.toISOString(),
  /** Threads has no direct messages: the text goes in a public reply. */
  delivery: "public_reply" as const,
})

const words = (raw: unknown, label: string, max = 30): string[] | WriteError => {
  if (raw == null) return []
  if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) return bad(`${label} is a list of words`)
  const out = [...new Set((raw as string[]).map((x) => x.trim()).filter(Boolean))]
  if (out.length > max || out.some((x) => x.length > 100)) return bad(`${label}: at most ${max} words of up to 100 characters`)
  return out
}

type Input = { name: string; keywordsInclude: string[]; keywordsExclude: string[]; postScope: "all" | "specific"; mediaIds: string[]; replyText: string }

export function validateTrigger(raw: unknown, base?: TriggerRow): { ok: true; value: Input } | WriteError {
  const b = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null
  if (!b) return bad("the body is a JSON object")
  const pick = <T,>(k: string, d: T): unknown => (k in b ? b[k] : d)
  const name = String(pick("name", base?.name ?? "")).trim()
  if (!name || name.length > 80) return bad("name is a text of 1 to 80 characters")
  const inc = words(pick("keywordsInclude", base?.keywords_include ?? []), "keywordsInclude")
  if (!Array.isArray(inc)) return inc
  if (inc.length === 0) return bad("keywordsInclude needs at least one word")
  const exc = words(pick("keywordsExclude", base?.keywords_exclude ?? []), "keywordsExclude")
  if (!Array.isArray(exc)) return exc
  const scope = pick("postScope", base?.post_scope ?? "all")
  if (scope !== "all" && scope !== "specific") return bad("postScope is all or specific")
  const media = words(pick("mediaIds", base?.media_ids ?? []), "mediaIds", 50)
  if (!Array.isArray(media)) return media
  if (scope === "specific" && media.length === 0) return bad("postScope specific needs mediaIds (the ids of the Threads posts)")
  const reply = pick("replyText", base?.reply_text ?? "")
  if (typeof reply !== "string" || !reply.trim()) return bad("replyText is the text of the public reply (put the link in it)")
  if (reply.trim().length > THREADS_LIMITS.textChars) return bad(`replyText is at most ${THREADS_LIMITS.textChars} characters`)
  return { ok: true, value: { name, keywordsInclude: inc, keywordsExclude: exc, postScope: scope, mediaIds: scope === "all" ? [] : media, replyText: reply.trim() } }
}

async function isThreads(db: Db, userId: string, accountId: string) {
  const [a] = await db.query<{ platform: string }>(`select platform from ig_accounts where id = $1 and user_id = $2`, [accountId, userId])
  return a?.platform === "threads"
}

export async function listTriggers(db: Db, userId: string, accountId: string): Promise<TriggerRow[]> {
  return db.query<TriggerRow>(`select ${COLS} from threads_triggers where ig_account_id = $1 and user_id = $2 order by created_at, id`, [accountId, userId])
}

export async function getTrigger(db: Db, userId: string, accountId: string, id: string): Promise<TriggerRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null
  const [t] = await db.query<TriggerRow>(`select ${COLS} from threads_triggers where id = $1 and ig_account_id = $2 and user_id = $3`, [id, accountId, userId])
  return t ?? null
}

const auditView = (t: TriggerRow) => ({ active: t.is_active, name: t.name, keywords: t.keywords_include, scope: t.post_scope })

/** A new trigger is born OFF and unapproved. */
export async function createTrigger(db: Db, actor: Actor, accountId: string, raw: unknown, createdBy: "panel" | "coordinator") {
  if (!(await isThreads(db, actor.userId, accountId))) return bad("this account is not a Threads profile", "unsupported_platform")
  const v = validateTrigger(raw)
  if (!v.ok) return v
  const i = v.value
  const [row] = await db.query<{ id: string }>(
    `insert into threads_triggers (user_id, ig_account_id, name, keywords_include, keywords_exclude, post_scope, media_ids, reply_text, created_by)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) returning id`,
    [actor.userId, accountId, i.name, i.keywordsInclude, i.keywordsExclude, i.postScope, i.mediaIds, i.replyText, createdBy],
  )
  const t = (await getTrigger(db, actor.userId, accountId, row.id))!
  await audit(db, actor, { action: "threads_trigger.create", targetType: "threads_trigger", targetId: t.id, after: auditView(t) })
  return { ok: true as const, trigger: triggerView(t) }
}

/** Editing takes the approval away: the changed text needs the owner's yes again. */
export async function updateTrigger(db: Db, actor: Actor, accountId: string, id: string, raw: unknown) {
  const t = await getTrigger(db, actor.userId, accountId, id)
  if (!t) return bad("trigger not found", "not_found", 404)
  const v = validateTrigger(raw, t)
  if (!v.ok) return v
  const i = v.value
  await db.query(
    `update threads_triggers set name = $4, keywords_include = $5, keywords_exclude = $6, post_scope = $7, media_ids = $8, reply_text = $9,
       is_active = false, approved_by = null, approved_at = null, updated_at = now()
     where id = $1 and ig_account_id = $2 and user_id = $3`,
    [id, accountId, actor.userId, i.name, i.keywordsInclude, i.keywordsExclude, i.postScope, i.mediaIds, i.replyText],
  )
  const after = (await getTrigger(db, actor.userId, accountId, id))!
  await audit(db, actor, { action: "threads_trigger.update", targetType: "threads_trigger", targetId: id, before: auditView(t), after: auditView(after) })
  return { ok: true as const, trigger: triggerView(after) }
}

/** The owner's yes: turns the trigger on. The caller checks confirmedByOwner. */
export async function approveTrigger(db: Db, actor: Actor, accountId: string, id: string) {
  const t = await getTrigger(db, actor.userId, accountId, id)
  if (!t) return bad("trigger not found", "not_found", 404)
  await db.query(`update threads_triggers set is_active = true, approved_by = $4, approved_at = now(), updated_at = now() where id = $1 and ig_account_id = $2 and user_id = $3`, [id, accountId, actor.userId, actor.keyName])
  const after = (await getTrigger(db, actor.userId, accountId, id))!
  await audit(db, actor, { action: "threads_trigger.approve", targetType: "threads_trigger", targetId: id, before: auditView(t), after: auditView(after), confirmed: true })
  return { ok: true as const, trigger: triggerView(after) }
}

/** Turning off never needs a yes. The approval goes with it: turning it back on is the owner's call (approve again). */
export async function disableTrigger(db: Db, actor: Actor, accountId: string, id: string) {
  const t = await getTrigger(db, actor.userId, accountId, id)
  if (!t) return bad("trigger not found", "not_found", 404)
  await db.query(`update threads_triggers set is_active = false, approved_by = null, approved_at = null, updated_at = now() where id = $1 and ig_account_id = $2 and user_id = $3`, [id, accountId, actor.userId])
  const after = (await getTrigger(db, actor.userId, accountId, id))!
  await audit(db, actor, { action: "threads_trigger.disable", targetType: "threads_trigger", targetId: id, before: auditView(t), after: auditView(after), confirmed: true })
  return { ok: true as const, trigger: triggerView(after) }
}

export async function deleteTrigger(db: Db, actor: Actor, accountId: string, id: string) {
  const t = await getTrigger(db, actor.userId, accountId, id)
  if (!t) return bad("trigger not found", "not_found", 404)
  await db.query(`delete from threads_triggers where id = $1 and ig_account_id = $2 and user_id = $3`, [id, accountId, actor.userId])
  await audit(db, actor, { action: "threads_trigger.delete", targetType: "threads_trigger", targetId: id, before: auditView(t), confirmed: true })
  return { ok: true as const, deleted: id }
}

/** Whether a reply's text fires the trigger (an excluded word always wins). */
export function triggerMatches(t: Pick<TriggerRow, "keywords_include" | "keywords_exclude" | "post_scope" | "media_ids">, text: string, postId: string): boolean {
  if (t.post_scope === "specific" && !t.media_ids.includes(postId)) return false
  if (t.keywords_exclude.some((k) => matchesKeyword(text, k))) return false
  return t.keywords_include.some((k) => matchesKeyword(text, k))
}

export type TriggerDeps = { db: Db; encKey: string; publisher?: InstagramPublisher; now?: () => Date; sleep?: (ms: number) => Promise<void>; waitMs?: number; log?: (m: string, d?: unknown) => void }

const clean = (m: string) => m.replace(/access_token=[^&\s]+/gi, "access_token=***").replace(/Bearer\s+\S+/gi, "Bearer ***").slice(0, 300)

/**
 * Answers new replies that match an active, approved trigger. Called by the worker every cycle.
 * Returns how many public replies were sent.
 */
export async function runThreadsTriggers(d: TriggerDeps): Promise<number> {
  const { db } = d
  const now = (d.now ?? (() => new Date()))()
  const pub = d.publisher ?? threadsPublisher()
  const accounts = await db.query<{ id: string; ig_user_id: string; username: string; access_token_enc: Uint8Array; scopes: string[] }>(
    `select id, ig_user_id, username, access_token_enc, scopes from ig_accounts where platform = 'threads' and status = 'ok' order by id`,
  )
  let sent = 0
  for (const a of accounts) {
    if (threadsLacksReplyScopes(a.scopes)) continue
    if (!(await isOn(db, a.id, "automation"))) continue
    const triggers = (await db.query<TriggerRow>(`select ${COLS} from threads_triggers where ig_account_id = $1 and is_active and approved_at is not null order by created_at, id`, [a.id]))
    if (!triggers.length) continue
    const pending = await db.query<{ id: string; reply_id: string; root_post_id: string; username: string | null; text: string; created_at: Date }>(
      `select id, reply_id, root_post_id, username, text, created_at from threads_replies
       where ig_account_id = $1 and status = 'new' and created_at > $2::timestamptz - make_interval(hours => $3)
       order by created_at, id limit $4`,
      [a.id, now, MAX_REPLY_AGE_HOURS, REPLIES_PER_CYCLE],
    )
    for (const r of pending) {
      const t = triggers.find((x) => triggerMatches(x, r.text, r.root_post_id))
      if (!t || !r.username) {
        await db.query(`update threads_replies set status = 'ignored', error = $2 where id = $1 and status = 'new'`, [r.id, r.username ? NO_TRIGGER : "no username"])
        continue
      }
      // hourly cap: the reply waits (stays 'new') for the next cycle
      const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from threads_replies where ig_account_id = $1 and answered_at > $2::timestamptz - interval '1 hour'`, [a.id, now])
      if (n >= REPLIES_PER_HOUR) break
      // claim: the unique index allows one answer per person, post and trigger
      try {
        const claimed = await db.query(`update threads_replies set status = 'matched', trigger_id = $2 where id = $1 and status = 'new' returning id`, [r.id, t.id])
        if (!claimed.length) continue
      } catch {
        await db.query(`update threads_replies set status = 'ignored', error = 'already answered this person on this post' where id = $1`, [r.id])
        continue
      }
      // the person is a lead of this profile as soon as the trigger took their reply (even if the send fails later)
      await captureThreadsLead(db, a.id, { username: r.username, postId: r.root_post_id, keyword: matchedKeyword(t.keywords_include, r.text), text: r.text }).catch((e) => d.log?.("threads lead failed", String(e)))
      try {
        const out = await replyOnThreads(pub, decrypt(a.access_token_enc, d.encKey), a.ig_user_id, r.reply_id, t.reply_text, { sleep: d.sleep, waitMs: d.waitMs })
        await db.query(`update threads_replies set status = 'replied', public_reply_id = $2, answered_at = $3, error = null where id = $1`, [r.id, out.id, now])
        sent++
      } catch (e) {
        const msg = clean(e instanceof Error ? e.message : String(e))
        await db.query(`update threads_replies set status = 'failed', error = $2, answered_at = $3 where id = $1`, [r.id, msg, now])
        d.log?.("threads reply failed", { account: a.username, error: msg })
      }
    }
  }
  return sent
}
