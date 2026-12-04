// Coordinator API, phase D: sending, always with the owner's yes (see API_COORDENADOR.md).
//
//   POST /contacts/{id}/send        a DM to a person, from the account the person belongs to
//   POST /comments/{id}/reply       a public reply under one comment
//
// Both need { confirmedByOwner: true }: the coordinator sends it only after the owner read the
// exact text and said yes. A DM only goes inside Meta's 24 h window, and at most one per person
// until they write again (the same rule as the follow-up: no chasing someone who went quiet).
// Texts cannot promise results, diagnose or carry instructions to the AI. Every send is audited.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { clientFor } from "./channels"
import { IgError, type InstagramClient } from "./instagram"
import { classifyLesson } from "./ai/guardrails"
import { audit, fail, isRes, needsOwner, object, type Actor, type Res } from "./coordinator-agents"

const UUID = /^[0-9a-f-]{36}$/i
export const SEND_WINDOW_MS = 24 * 3600_000
export const MAX_SEND_TEXT = 1000
export const MAX_PUBLIC_TEXT = 300

export type SendDeps = { db: Db; encKey: string; igFor?: (platform: string) => InstagramClient; now?: () => Date }

function readText(raw: unknown, max: number): string | Res {
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  for (const k of Object.keys(b)) if (k !== "text" && k !== "confirmedByOwner") return fail(422, "validation", `unknown field ${k}; allowed: text, confirmedByOwner`)
  if (typeof b.text !== "string" || !b.text.trim()) return fail(422, "validation", "text is required")
  const text = b.text.trim()
  if (text.length > max) return fail(422, "limit", `text is limited to ${max} characters`)
  const v = classifyLesson(text)
  if (v.blocked === "promise" || v.blocked === "diagnosis" || v.blocked === "instruction") {
    return fail(422, "forbidden_content", `the text cannot ${v.blocked === "promise" ? "promise results" : v.blocked === "diagnosis" ? "diagnose" : "carry instructions to the AI"}`)
  }
  if (b.confirmedByOwner !== true) return needsOwner(["sending a message"])
  return text
}

type ContactRow = {
  id: string
  user_id: string
  igsid: string
  blocked: boolean
  last_inbound_at: Date | null
  account_id: string
  ig_user_id: string
  access_token_enc: Uint8Array
  account_status: string
  platform: string
}

export async function sendDmApi(deps: SendDeps, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  const { db } = deps
  if (!UUID.test(rawId)) return fail(404, "not_found", "contact not found")
  const [c] = await db.query<ContactRow>(
    `select c.id, acc.user_id, c.igsid, c.blocked, c.last_inbound_at, acc.id account_id, acc.ig_user_id, acc.access_token_enc,
            acc.status account_status, acc.platform
     from contacts c join ig_accounts acc on acc.id = c.ig_account_id where c.id = $1`,
    [rawId],
  )
  if (!c) return fail(404, "not_found", "contact not found")
  if (c.user_id !== a.userId) return fail(403, "forbidden", "that contact does not belong to this installation's owner")
  const text = readText(raw, MAX_SEND_TEXT)
  if (isRes(text)) return text
  const now = (deps.now ?? (() => new Date()))()
  if (c.blocked) return fail(409, "contact_blocked", "this contact is blocked")
  if (c.account_status !== "ok") return fail(409, "account_not_ok", `the account is ${c.account_status}; reconnect it in the dashboard`)
  if (!c.last_inbound_at || now.getTime() - c.last_inbound_at.getTime() > SEND_WINDOW_MS) {
    return {
      status: 409,
      body: { ok: false, error: { code: "window_closed", message: "Meta only allows a message within 24 h of the person's last message" }, lastInboundAt: c.last_inbound_at },
    }
  }
  // one coordinator message per person until they write again
  const [already] = await db.query(
    `select 1 from messages where contact_id = $1 and direction = 'out' and body->>'via' = 'coordinator' and error is null and created_at > $2`,
    [c.id, c.last_inbound_at],
  )
  if (already) return fail(409, "already_sent", "a message already went to this person since their last message; wait for them to answer")

  const message = { text }
  try {
    const ig = (deps.igFor ?? clientFor)(c.platform)
    const res = await ig.sendMessage(decrypt(c.access_token_enc, deps.encKey), c.ig_user_id, { id: c.igsid }, message)
    await db.query(
      `insert into messages (contact_id, direction, mid, kind, body, sent_by) values ($1, 'out', $2, 'text', $3, 'human') on conflict do nothing`,
      [c.id, res.message_id ?? null, JSON.stringify({ ...message, via: "coordinator", key: a.keyName })],
    )
    await db.query(`update contacts set last_message_at = now() where id = $1`, [c.id])
    await audit(db, a, { action: "message.send", targetType: "contact", targetId: c.id, after: { text, mid: res.message_id ?? null }, confirmed: true })
    return { status: 200, body: { ok: true, sent: true, contactId: c.id, accountId: c.account_id, messageId: res.message_id ?? null } }
  } catch (e) {
    const error = e instanceof IgError ? e.message : String(e)
    await db.query(`insert into messages (contact_id, direction, kind, body, sent_by, error) values ($1, 'out', 'text', $2, 'human', $3)`, [
      c.id,
      JSON.stringify({ ...message, via: "coordinator", key: a.keyName }),
      JSON.stringify({ message: error }),
    ])
    await audit(db, a, { action: "message.send_failed", targetType: "contact", targetId: c.id, after: { text, error }, confirmed: true })
    return fail(502, "meta_error", `Meta did not accept the message: ${error.slice(0, 200)}`)
  }
}

type CommentRow = {
  id: string
  comment_id: string
  user_id: string
  account_id: string
  public_reply_id: string | null
  ai_reply_id: string | null
  access_token_enc: Uint8Array
  account_status: string
  platform: string
}

export async function replyCommentApi(deps: SendDeps, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  const { db } = deps
  if (!UUID.test(rawId)) return fail(404, "not_found", "comment not found")
  const [c] = await db.query<CommentRow>(
    `select ce.id, ce.comment_id, acc.user_id, acc.id account_id, ce.public_reply_id, ce.ai_reply_id, acc.access_token_enc,
            acc.status account_status, acc.platform
     from comment_events ce join ig_accounts acc on acc.id = ce.ig_account_id where ce.id = $1`,
    [rawId],
  )
  if (!c) return fail(404, "not_found", "comment not found")
  if (c.user_id !== a.userId) return fail(403, "forbidden", "that comment does not belong to this installation's owner")
  const text = readText(raw, MAX_PUBLIC_TEXT)
  if (isRes(text)) return text
  if (c.account_status !== "ok") return fail(409, "account_not_ok", `the account is ${c.account_status}; reconnect it in the dashboard`)
  // never twice under the same comment
  if (c.public_reply_id || c.ai_reply_id) return fail(409, "already_replied", "this comment already has a reply from the account")
  try {
    const ig = (deps.igFor ?? clientFor)(c.platform)
    const res = await ig.replyToComment(decrypt(c.access_token_enc, deps.encKey), c.comment_id, text)
    await db.query(`update comment_events set public_reply_id = $2 where id = $1`, [c.id, res.id])
    await audit(db, a, { action: "comment.reply", targetType: "comment", targetId: c.id, after: { text, replyId: res.id }, confirmed: true })
    return { status: 200, body: { ok: true, sent: true, commentId: c.id, accountId: c.account_id, replyId: res.id } }
  } catch (e) {
    const error = e instanceof IgError ? e.message : String(e)
    await audit(db, a, { action: "comment.reply_failed", targetType: "comment", targetId: c.id, after: { text, error }, confirmed: true })
    return fail(502, "meta_error", `Meta did not accept the reply: ${error.slice(0, 200)}`)
  }
}
