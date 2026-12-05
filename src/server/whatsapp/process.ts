// Turns stored WhatsApp events into contacts, conversation messages and AI answers.
// The number (phone_number_id) picks the account; everything stays inside that account.

import type { Db } from "../db"
import type { EngineDeps } from "../engine/engine"
import { answerDm } from "../ai/dm"
import { decrypt } from "../crypto"
import { recordOrigin } from "../contact-origin"

type EventRow = { id: string; phone_number_id: string; kind: "message" | "status"; wa_id: string | null; payload: Record<string, unknown> }
type AccountRow = { id: string; ig_user_id: string; user_id: string; access_token_enc: Uint8Array; status: string }

/** Text of an inbound WhatsApp message, and whether it is plain text. */
export function inboundText(p: Record<string, unknown>): { text: string; kind: "text" | "media" } {
  const type = String(p.type ?? "")
  if (type === "text") return { text: String((p.text as { body?: string } | undefined)?.body ?? ""), kind: "text" }
  if (type === "button") return { text: String((p.button as { text?: string } | undefined)?.text ?? ""), kind: "text" }
  if (type === "interactive") {
    const i = p.interactive as { button_reply?: { title?: string }; list_reply?: { title?: string } } | undefined
    return { text: String(i?.button_reply?.title ?? i?.list_reply?.title ?? ""), kind: "text" }
  }
  const media = p[type] as { caption?: string } | undefined
  return { text: String(media?.caption ?? ""), kind: "media" }
}

export async function processWhatsApp(deps: EngineDeps, limit = 25): Promise<number> {
  const { db } = deps
  const events = await db.query<EventRow>(
    `select id, phone_number_id, kind, wa_id, payload from whatsapp_events where processed_at is null order by id limit $1`,
    [limit],
  )
  let done = 0
  for (const ev of events) {
    try {
      if (ev.kind === "message") await onMessage(deps, ev)
      else await onStatus(db, ev)
      await db.query(`update whatsapp_events set processed_at = now() where id = $1`, [ev.id])
      done++
    } catch (e) {
      deps.log?.("whatsapp event failed", { id: ev.id, error: String(e) })
      await db.query(`update whatsapp_events set processed_at = now() where id = $1`, [ev.id]).catch(() => {})
    }
  }
  return done
}

async function accountOf(db: Db, phoneNumberId: string): Promise<AccountRow | null> {
  const [a] = await db.query<AccountRow>(
    `select a.id, a.ig_user_id, a.user_id, a.access_token_enc, a.status
     from whatsapp_numbers n join ig_accounts a on a.id = n.ig_account_id
     where n.phone_number_id = $1 and a.platform = 'whatsapp' and a.status <> 'disconnected'`,
    [phoneNumberId],
  )
  return a ?? null
}

async function onMessage(deps: EngineDeps, ev: EventRow) {
  const { db } = deps
  const account = await accountOf(db, ev.phone_number_id)
  // a number nobody connected yet: nothing is created, the card shows it as detected
  if (!account || !ev.wa_id) return
  const profile = (ev.payload.profile_name as string | null) || null
  const [contact] = await db.query<{ id: string }>(
    `insert into contacts (ig_account_id, igsid, username, name, opted_in, last_inbound_at, last_message_at, unread_count)
     values ($1, $2, $3, $4, true, now(), now(), 1)
     on conflict (ig_account_id, igsid) do update set
       username = coalesce(contacts.username, excluded.username),
       name = coalesce(contacts.name, excluded.name),
       opted_in = true, last_inbound_at = now(), last_message_at = now(),
       unread_count = contacts.unread_count + 1, inbox_status = 'open'
     returning id`,
    [account.id, ev.wa_id, profile ?? `+${ev.wa_id}`, profile],
  )
  await recordOrigin(db, contact.id, { channel: "whatsapp" })
  const { text, kind } = inboundText(ev.payload)
  await db.query(`insert into messages (contact_id, direction, mid, kind, body) values ($1, 'in', $2, $3, $4) on conflict do nothing`, [
    contact.id,
    String(ev.payload.id ?? "") || null,
    kind,
    JSON.stringify({ text, type: ev.payload.type ?? null }),
  ])
  if (deps.ai && kind === "text" && text.trim()) {
    const token = decrypt(account.access_token_enc, deps.encKey)
    await answerDm(
      { ...deps, ig: deps.wa ?? deps.ig, ai: deps.ai },
      { id: account.id, ig_user_id: account.ig_user_id, user_id: account.user_id },
      token,
      contact.id,
      text,
      "text",
    )
  }
}

// A delivery status: a failure is written on the message so the team sees it in the inbox.
async function onStatus(db: Db, ev: EventRow) {
  if (ev.payload.status !== "failed") return
  await db.query(`update messages set error = $2 where mid = $1 and error is null`, [String(ev.payload.id ?? ""), JSON.stringify(ev.payload.errors ?? { status: "failed" })])
}
