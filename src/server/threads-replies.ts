// Receiving replies on Threads (phase 6a). Two ways in, both end in threads_replies:
//   - webhook "replies" (needs threads_read_replies with Advanced Access and a verified business;
//     the callback URL is /api/webhooks/threads), and
//   - reading: for each recent post of the account, GET /{post-id}/conversation (the API's own
//     endpoint), every few minutes from the worker. It works with the permission alone.
// Only replies under the account's OWN posts are read, never our own replies, each once per
// account. Nothing here answers anyone (that is phase 6b) and nothing leaves the account: every
// query carries the account id. Threads has no direct messages in its API: everything is public.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { isOn } from "./switches"
import { httpThreads, threadsLacksReplyScopes, type ThreadsClient, type ThreadsReply } from "./threads"

export const POLL_MIN_MINUTES = 5
export const POLL_POSTS = 15
export const POLL_POST_AGE_DAYS = 7
export const POLL_ACCOUNTS_PER_CYCLE = 5

export type ReplyInput = { replyId: string; rootPostId: string; repliedToId?: string | null; username?: string | null; text?: string; permalink?: string | null; at?: Date | null }

/** Stores a reply once. Our own replies are never stored. Returns true when it is new. */
export async function storeReply(db: Db, account: { id: string; username: string }, r: ReplyInput, source: "poll" | "webhook"): Promise<boolean> {
  if (!r.replyId || !r.rootPostId) return false
  if (r.username && r.username.toLowerCase() === account.username.toLowerCase()) return false
  const rows = await db.query(
    `insert into threads_replies (ig_account_id, reply_id, root_post_id, replied_to_id, username, text, permalink, replied_at, source)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9) on conflict (ig_account_id, reply_id) do nothing returning id`,
    [account.id, r.replyId, r.rootPostId, r.repliedToId ?? null, r.username ?? null, (r.text ?? "").slice(0, 2000), r.permalink ?? null, r.at ?? null, source],
  )
  return rows.length > 0
}

/** A ThreadsReply from the reading endpoint -> ReplyInput (null: not a reply of someone else). */
export function fromApiReply(root: string, x: ThreadsReply): ReplyInput | null {
  if (x.is_reply === false || x.is_reply_owned_by_me) return null
  if (x.hide_status && x.hide_status !== "NOT_HUSHED" && x.hide_status !== "UNHUSHED") return null // hidden replies are not answered
  return { replyId: x.id, rootPostId: x.root_post?.id ?? root, repliedToId: x.replied_to?.id ?? null, username: x.username ?? null, text: x.text, permalink: x.permalink ?? null, at: x.timestamp ? new Date(x.timestamp) : null }
}

type WebhookValue = { id?: string; username?: string; text?: string; permalink?: string; timestamp?: string; replied_to?: { id?: string }; root_post?: { id?: string; owner_id?: string } }
type WebhookItem = { targetId: string; value: WebhookValue }

/** Both shapes Meta may send: the flat one in the Threads docs and the usual entry/changes one. */
export function threadsWebhookItems(body: unknown): WebhookItem[] {
  const b = body as { target_id?: string; values?: { field?: string; value?: WebhookValue }; entry?: { id?: string; changes?: { field?: string; value?: WebhookValue }[] }[] }
  const out: WebhookItem[] = []
  if (b?.values?.field === "replies" && b.values.value) out.push({ targetId: String(b.target_id ?? b.values.value.root_post?.owner_id ?? ""), value: b.values.value })
  for (const e of b?.entry ?? []) for (const c of e.changes ?? []) if (c.field === "replies" && c.value) out.push({ targetId: String(e.id ?? c.value.root_post?.owner_id ?? ""), value: c.value })
  return out.filter((i) => i.targetId && i.value.id)
}

/** Webhook -> threads_replies. The account is found by the Threads user id the reply was left under. */
export async function ingestThreadsWebhook(db: Db, body: unknown): Promise<{ items: number; stored: number }> {
  const items = threadsWebhookItems(body)
  let stored = 0
  for (const it of items) {
    const [acc] = await db.query<{ id: string; username: string; status: string }>(`select id, username, status from ig_accounts where ig_user_id = $1 and platform = 'threads'`, [it.targetId])
    if (!acc || acc.status !== "ok") continue
    if (!(await isOn(db, acc.id, "automation"))) continue // automation off: nothing is kept
    const v = it.value
    const root = v.root_post?.id
    if (!root) continue
    const ok = await storeReply(db, acc, { replyId: v.id!, rootPostId: root, repliedToId: v.replied_to?.id, username: v.username, text: v.text, permalink: v.permalink, at: v.timestamp ? new Date(v.timestamp) : null }, "webhook")
    if (ok) stored++
  }
  return { items: items.length, stored }
}

export type PollDeps = { db: Db; encKey: string; client?: Pick<ThreadsClient, "listOwnPosts" | "listConversation">; now?: () => Date; log?: (m: string, d?: unknown) => void }

/**
 * Reads the conversations of each Threads account's recent posts. Only accounts whose
 * automation switch is on and that hold the reply permissions; each account at most once every
 * POLL_MIN_MINUTES. Returns how many new replies were stored.
 */
export async function pollThreadsReplies(d: PollDeps): Promise<number> {
  const { db } = d
  const client = d.client ?? httpThreads()
  const now = (d.now ?? (() => new Date()))()
  const accounts = await db.query<{ id: string; username: string; access_token_enc: Uint8Array; scopes: string[] }>(
    `select id, username, access_token_enc, scopes from ig_accounts where platform = 'threads' and status = 'ok' order by id`,
  )
  let stored = 0
  let done = 0
  for (const a of accounts) {
    if (done >= POLL_ACCOUNTS_PER_CYCLE) break
    if (threadsLacksReplyScopes(a.scopes)) continue
    if (!(await isOn(db, a.id, "automation"))) continue
    const key = `threads_poll:${a.id}`
    const [last] = await db.query<{ value: string }>(`select value from app_settings where key = $1`, [key])
    if (last && now.getTime() - new Date(last.value).getTime() < POLL_MIN_MINUTES * 60_000) continue
    // stamped first: a failing call is not repeated every cycle
    await db.query(`insert into app_settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()`, [key, now.toISOString()])
    done++
    try {
      const token = decrypt(a.access_token_enc, d.encKey)
      const since = now.getTime() - POLL_POST_AGE_DAYS * 86_400_000
      const posts = ((await client.listOwnPosts(token, POLL_POSTS)).data ?? []).filter((p) => !p.timestamp || new Date(p.timestamp).getTime() >= since)
      for (const p of posts) {
        const conv = (await client.listConversation(token, p.id)).data ?? []
        for (const x of conv) {
          const r = fromApiReply(p.id, x)
          if (r && (await storeReply(db, a, r, "poll"))) stored++
        }
      }
    } catch (e) {
      d.log?.("threads replies could not be read", { account: a.username, error: String(e).replace(/access_token=[^&\s]+/gi, "access_token=***").slice(0, 300) })
    }
  }
  return stored
}

export type ReplyView = { id: string; replyId: string; postId: string; repliedToId: string | null; username: string | null; text: string; permalink: string | null; repliedAt: string | null; source: string; status: string; error: string | null }

export async function listThreadsReplies(db: Db, accountId: string, o: { status?: string; limit?: number } = {}): Promise<ReplyView[]> {
  const rows = await db.query<{ id: string; reply_id: string; root_post_id: string; replied_to_id: string | null; username: string | null; text: string; permalink: string | null; replied_at: Date | null; source: string; status: string; error: string | null }>(
    `select id, reply_id, root_post_id, replied_to_id, username, text, permalink, replied_at, source, status, error from threads_replies
     where ig_account_id = $1 and ($2::text is null or status = $2) order by coalesce(replied_at, created_at) desc, id limit $3`,
    [accountId, o.status ?? null, Math.min(100, Math.max(1, o.limit ?? 50))],
  )
  return rows.map((r) => ({ id: r.id, replyId: r.reply_id, postId: r.root_post_id, repliedToId: r.replied_to_id, username: r.username, text: r.text, permalink: r.permalink, repliedAt: r.replied_at?.toISOString() ?? null, source: r.source, status: r.status, error: r.error }))
}
