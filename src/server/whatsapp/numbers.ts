// WhatsApp numbers seen by the webhook and which connected account each one belongs to.

import type { Db } from "../db"
import { encrypt } from "../crypto"

export type WaNumber = {
  phone_number_id: string
  waba_id: string | null
  display_phone: string | null
  events: number
  last_at: Date | null
  account_id: string | null
  account_username: string | null
}

/** Numbers that sent events plus numbers already linked, with the account they belong to. */
export async function listWhatsAppNumbers(db: Db, userId: string): Promise<WaNumber[]> {
  return db.query<WaNumber>(
    `with seen as (
       select phone_number_id, max(waba_id) waba_id, count(*)::int events, max(received_at) last_at,
              max(payload->>'display_phone_number') display_phone
       from whatsapp_events group by phone_number_id
     )
     select coalesce(s.phone_number_id, n.phone_number_id) phone_number_id,
            coalesce(n.waba_id, s.waba_id) waba_id,
            coalesce(n.display_phone, s.display_phone) display_phone,
            coalesce(s.events, 0) events, s.last_at,
            a.id account_id, a.username account_username
     from seen s
     full join (select * from whatsapp_numbers where user_id = $1) n on n.phone_number_id = s.phone_number_id
     left join ig_accounts a on a.id = n.ig_account_id
     where n.phone_number_id is not null
        or not exists (select 1 from whatsapp_numbers o where o.phone_number_id = s.phone_number_id)
     order by s.last_at desc nulls last`,
    [userId],
  )
}

/** Connects a detected number as an account of its own (platform 'whatsapp'). */
export async function connectWhatsAppNumber(db: Db, userId: string, phoneNumberId: string, encKey: string): Promise<boolean> {
  if (!/^\d{5,25}$/.test(phoneNumberId)) return false
  const [taken] = await db.query(`select 1 from whatsapp_numbers where phone_number_id = $1`, [phoneNumberId])
  if (taken) return false
  const [seen] = await db.query<{ waba_id: string; display_phone: string | null }>(
    `select max(waba_id) waba_id, max(payload->>'display_phone_number') display_phone from whatsapp_events where phone_number_id = $1`,
    [phoneNumberId],
  )
  if (!seen?.waba_id) return false
  const label = seen.display_phone ? `+${seen.display_phone}` : phoneNumberId
  // the sending token lives in WHATSAPP_ACCESS_TOKEN; this copy is only a fallback
  const token = process.env.WHATSAPP_ACCESS_TOKEN?.trim() || "env"
  const [acc] = await db.query<{ id: string }>(
    `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, status, platform, webhooks_subscribed)
     values ($1, $2, $3, $4, now() + interval '10 years', 'ok', 'whatsapp', true)
     on conflict (ig_user_id) do update set status = 'ok', username = excluded.username, access_token_enc = excluded.access_token_enc
       where ig_accounts.platform = 'whatsapp' and ig_accounts.user_id = excluded.user_id
     returning id`,
    [userId, phoneNumberId, label, encrypt(token, encKey)],
  )
  if (!acc) return false
  await db.query(
    `insert into whatsapp_numbers (phone_number_id, user_id, ig_account_id, waba_id, display_phone) values ($1, $2, $3, $4, $5)`,
    [phoneNumberId, userId, acc.id, seen.waba_id, seen.display_phone],
  )
  // contacts that wrote before the number was connected are picked up by the next cycle
  await db.query(`update whatsapp_events set processed_at = null where phone_number_id = $1 and kind = 'message'`, [phoneNumberId])
  return true
}

/** Disconnects the number: the account is kept as disconnected so history stays. */
export async function disconnectWhatsAppNumber(db: Db, userId: string, phoneNumberId: string) {
  await db.query(
    `update ig_accounts set status = 'disconnected' where id = (select ig_account_id from whatsapp_numbers where phone_number_id = $1 and user_id = $2)`,
    [phoneNumberId, userId],
  )
  await db.query(`delete from whatsapp_numbers where phone_number_id = $1 and user_id = $2`, [phoneNumberId, userId])
}
