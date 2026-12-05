// Answer any reply on Threads (phase 6c). The account's AI agent writes a short, human answer to
// what the person said, in PUBLIC under their reply: the Threads API has no direct messages.
// Order of every step, nothing skips one:
//   1. the owner turned it on for THIS account (born off; only the owner's yes turns it on)
//   2. the account's `automation` switch is on, it holds threads_manage_replies and has an agent
//   3. the reply is someone else's (never our own), under one of our posts, at most 24 h old,
//      and no keyword trigger took it (an approved trigger sees a reply first)
//   4. one answer per person per post (a unique index claims it before anything is sent)
//   5. it waits 3 to 8 minutes before answering, never right away
//   6. at most REPLIES_PER_HOUR public replies per account per hour (shared with the triggers)
// The text goes out only if it passes publicText (no promise, diagnosis, link, phone or price);
// when the agent does not know the subject it stays quiet and the reply is left for the team.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { audit, type Actor } from "./coordinator-agents"
import { isOn } from "./switches"
import { threadsLacksReplyScopes, httpThreads } from "./threads"
import { replyOnThreads, threadsPublisher } from "./threads-publish"
import type { InstagramPublisher } from "./instagram-publish"
import { REPLIES_PER_HOUR, MAX_REPLY_AGE_HOURS, REPLIES_PER_CYCLE, NO_TRIGGER, type WriteError } from "./threads-triggers"
import type { AiClient } from "./ai/openrouter"
import { runTurn } from "./ai/assistant"
import { COMMENT_DELAY_MIN, COMMENT_DM_INVITE, COMMENT_MAX_CHARS, publicText } from "./ai/comments"
import { HANDOFF_MARKER } from "./ai/rules"
import { captureThreadsLead } from "./contact-origin"

const STUCK_MS = 10 * 60_000
const bad = (message: string, code = "validation", status = 422): WriteError => ({ ok: false, status, code, message })

export type AutoRow = { enabled: boolean; approved_by: string | null; approved_at: Date | null }

export const autoView = (accountId: string, r: AutoRow | null, hasAgent: boolean) => ({
  accountId,
  enabled: r?.enabled ?? false,
  approvedBy: r?.approved_by ?? null,
  approvedAt: r?.approved_at?.toISOString() ?? null,
  hasAgent,
  /** Threads has no direct messages: the answer goes in public. */
  delivery: "public_reply" as const,
})

async function account(db: Db, userId: string, accountId: string) {
  const [a] = await db.query<{ platform: string; ai_agent_id: string | null }>(`select platform, ai_agent_id from ig_accounts where id = $1 and user_id = $2`, [accountId, userId])
  return a ?? null
}

export async function getAutoReply(db: Db, userId: string, accountId: string) {
  const a = await account(db, userId, accountId)
  if (!a || a.platform !== "threads") return bad("this account is not a Threads profile", "unsupported_platform")
  const [r] = await db.query<AutoRow>(`select enabled, approved_by, approved_at from threads_auto_reply where ig_account_id = $1 and user_id = $2`, [accountId, userId])
  return { ok: true as const, autoReply: autoView(accountId, r ?? null, !!a.ai_agent_id) }
}

/** The owner's yes: turns answering every reply on. The caller checks confirmedByOwner. */
export async function approveAutoReply(db: Db, actor: Actor, accountId: string) {
  const a = await account(db, actor.userId, accountId)
  if (!a || a.platform !== "threads") return bad("this account is not a Threads profile", "unsupported_platform")
  if (!a.ai_agent_id) return bad("this profile has no AI agent: link one first (the owner's choice)", "no_agent")
  const before = await getAutoReply(db, actor.userId, accountId)
  await db.query(
    `insert into threads_auto_reply (ig_account_id, user_id, enabled, approved_by, approved_at) values ($1, $2, true, $3, now())
     on conflict (ig_account_id) do update set enabled = true, approved_by = $3, approved_at = now(), updated_at = now()`,
    [accountId, actor.userId, actor.keyName],
  )
  const after = await getAutoReply(db, actor.userId, accountId)
  await audit(db, actor, { action: "threads_auto_reply.approve", targetType: "ig_account", targetId: accountId, before: before.ok ? { enabled: before.autoReply.enabled } : null, after: { enabled: true }, confirmed: true })
  return after
}

/** Turning off never needs a yes; turning it back on is the owner's call. */
export async function disableAutoReply(db: Db, actor: Actor, accountId: string) {
  const a = await account(db, actor.userId, accountId)
  if (!a || a.platform !== "threads") return bad("this account is not a Threads profile", "unsupported_platform")
  const before = await getAutoReply(db, actor.userId, accountId)
  await db.query(`update threads_auto_reply set enabled = false, approved_by = null, approved_at = null, updated_at = now() where ig_account_id = $1 and user_id = $2`, [accountId, actor.userId])
  const after = await getAutoReply(db, actor.userId, accountId)
  await audit(db, actor, { action: "threads_auto_reply.disable", targetType: "ig_account", targetId: accountId, before: before.ok ? { enabled: before.autoReply.enabled } : null, after: { enabled: false }, confirmed: true })
  return after
}

export const autoSituation = (postText: string) => ({
  what: [
    "A pessoa deixou uma RESPOSTA PÚBLICA num post do Threads (a mensagem dela é a resposta). Sua resposta aparece em público, embaixo da resposta dela.",
    postText ? `Texto do post: «${postText.slice(0, 500)}»` : "",
    `Responda sobre o assunto em no máximo 2 frases curtas (até ${COMMENT_MAX_CHARS} caracteres), de forma natural e calorosa, como uma pessoa, sem repetir sempre a mesma frase, usando só o que está na base. Não peça nem cite dados pessoais, não fale de preço nem de saúde da pessoa em público e não escreva links.`,
    `Se a resposta só elogia ou reage, agradeça. Se a base não cobre o assunto, ou for algo pessoal, de saúde ou de preço, responda só ${HANDOFF_MARKER}.`,
  ].filter(Boolean).join("\n"),
  instruction: "",
  link: "",
})

export type AutoDeps = {
  db: Db
  ai: AiClient
  encKey: string
  publisher?: InstagramPublisher
  client?: Pick<ReturnType<typeof httpThreads>, "listOwnPosts">
  now?: () => Date
  sleep?: (ms: number) => Promise<void>
  waitMs?: number
  /** Minutes to wait before answering (tests pass 0). */
  delayMin?: () => number
  log?: (m: string, d?: unknown) => void
}

const clean = (m: string) => m.replace(/access_token=[^&\s]+/gi, "access_token=***").replace(/Bearer\s+\S+/gi, "Bearer ***").slice(0, 300)
const randomDelay = () => COMMENT_DELAY_MIN.min + Math.random() * (COMMENT_DELAY_MIN.max - COMMENT_DELAY_MIN.min)

/** Queues and answers. Called by the worker every cycle. Returns how many public answers went out. */
export async function runThreadsAutoReplies(d: AutoDeps): Promise<number> {
  const { db } = d
  const now = (d.now ?? (() => new Date()))()
  const pub = d.publisher ?? threadsPublisher()
  // a cycle stopped in the middle of sending: not retried (it may have gone out), the owner can see it
  await db.query(`update threads_replies set status = 'failed', error = 'interrupted while sending' where status = 'sending' and auto_due_at < $1::timestamptz - make_interval(secs => $2)`, [now, STUCK_MS / 1000])
  const accounts = await db.query<{ id: string; user_id: string; ig_user_id: string; username: string; access_token_enc: Uint8Array; scopes: string[]; ai_agent_id: string }>(
    `select a.id, a.user_id, a.ig_user_id, a.username, a.access_token_enc, a.scopes, a.ai_agent_id
     from ig_accounts a join threads_auto_reply r on r.ig_account_id = a.id and r.enabled and r.approved_at is not null
     where a.platform = 'threads' and a.status = 'ok' and a.ai_agent_id is not null order by a.id`,
  )
  let sent = 0
  for (const a of accounts) {
    if (threadsLacksReplyScopes(a.scopes)) continue
    if (!(await isOn(db, a.id, "automation"))) continue
    // 1) queue what no trigger took
    const fresh = await db.query<{ id: string; username: string | null; text: string }>(
      `select id, username, text from threads_replies
       where ig_account_id = $1 and auto_due_at is null
         and (status = 'new' and not exists (select 1 from threads_triggers g where g.ig_account_id = $1 and g.is_active and g.approved_at is not null)
              or status = 'ignored' and error = $5)
         and created_at > $2::timestamptz - make_interval(hours => $3)
       order by created_at, id limit $4`,
      [a.id, now, MAX_REPLY_AGE_HOURS, REPLIES_PER_CYCLE, NO_TRIGGER],
    )
    for (const r of fresh) {
      const skip = async (why: string) => void (await db.query(`update threads_replies set status = 'ignored', error = $2 where id = $1 and auto_due_at is null`, [r.id, `auto-reply skipped: ${why}`]))
      if (!r.username || r.username.toLowerCase() === a.username.toLowerCase()) { await skip("own or anonymous reply"); continue }
      if (!r.text.trim()) { await skip("empty reply"); continue }
      try {
        const q = await db.query(
          `update threads_replies t set status = 'queued', auto_due_at = $2, error = null
           where t.id = $1 and t.status in ('new', 'ignored')
             and not exists (select 1 from threads_replies o where o.ig_account_id = t.ig_account_id and o.root_post_id = t.root_post_id and lower(o.username) = lower(t.username)
                             and o.id <> t.id and (o.status in ('matched', 'replied') or o.auto_due_at is not null))
           returning id`,
          [r.id, new Date(now.getTime() + (d.delayMin ?? randomDelay)() * 60_000)],
        )
        if (!q.length) await skip("this person already has an answer on this post")
      } catch {
        await skip("this person already has an answer on this post")
      }
    }
    // 2) answer what is due
    const due = await db.query<{ id: string; reply_id: string; root_post_id: string; text: string }>(
      `select id, reply_id, root_post_id, text from threads_replies where ig_account_id = $1 and status = 'queued' and auto_due_at <= $2 order by auto_due_at, id limit $3`,
      [a.id, now, REPLIES_PER_CYCLE],
    )
    let posts: Map<string, string> | null = null
    for (const r of due) {
      const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from threads_replies where ig_account_id = $1 and answered_at > $2::timestamptz - interval '1 hour'`, [a.id, now])
      if (n >= REPLIES_PER_HOUR) break
      const claimed = await db.query(`update threads_replies set status = 'sending', auto_due_at = $2 where id = $1 and status = 'queued' returning id`, [r.id, now])
      if (!claimed.length) continue
      const finish = (status: string, error: string | null, extra: { text?: string; pubId?: string } = {}) =>
        db.query(`update threads_replies set status = $2, error = $3, auto_text = $4, public_reply_id = $5, answered_at = case when $5::text is null then answered_at else $6::timestamptz end where id = $1`, [r.id, status, error, extra.text ?? null, extra.pubId ?? null, now])
      try {
        const token = decrypt(a.access_token_enc, d.encKey)
        if (!posts) {
          posts = new Map()
          const list = await (d.client ?? httpThreads()).listOwnPosts(token, 25).catch(() => null)
          for (const p of list?.data ?? []) posts.set(p.id, p.text ?? "")
        }
        const t = await runTurn({ db, ai: d.ai, encKey: d.encKey, now: d.now }, { userId: a.user_id, agentId: a.ai_agent_id, source: "comment", history: [], text: r.text, situation: autoSituation(posts.get(r.root_post_id) ?? "") })
        if (t.kind === "unavailable") { await finish("failed", `ai ${t.why}`); continue }
        const text = t.kind === "reply" ? publicText(t.text) : COMMENT_DM_INVITE
        if (t.kind !== "reply" || text === COMMENT_DM_INVITE) { await finish("ignored", "auto-reply skipped: left for the team (the agent does not cover this or it is not for public)"); continue }
        const out = await replyOnThreads(pub, token, a.ig_user_id, r.reply_id, text, { sleep: d.sleep, waitMs: d.waitMs })
        await finish("replied", null, { text, pubId: out.id })
        const [who] = await db.query<{ username: string | null }>(`select username from threads_replies where id = $1`, [r.id])
        if (who?.username) await captureThreadsLead(db, a.id, { username: who.username, postId: r.root_post_id, text: r.text }).catch((e) => d.log?.("threads lead failed", String(e)))
        sent++
      } catch (e) {
        const msg = clean(e instanceof Error ? e.message : String(e))
        await finish("failed", msg)
        d.log?.("threads auto reply failed", { account: a.username, error: msg })
      }
    }
  }
  return sent
}
