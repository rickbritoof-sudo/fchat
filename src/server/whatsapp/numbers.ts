// WhatsApp numbers seen by the webhook and which connected account each one belongs to.

import type { Db } from "../db"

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

/** Links a number to one of the user's accounts (replacing an earlier link). */
export async function linkWhatsAppNumber(db: Db, userId: string, phoneNumberId: string, accountId: string): Promise<boolean> {
  if (!/^\d{5,25}$/.test(phoneNumberId)) return false
  const [acc] = await db.query(`select 1 from ig_accounts where id = $1 and user_id = $2`, [accountId, userId])
  if (!acc) return false
  const [taken] = await db.query(`select 1 from whatsapp_numbers where phone_number_id = $1 and user_id <> $2`, [phoneNumberId, userId])
  if (taken) return false
  const [seen] = await db.query<{ waba_id: string; display_phone: string | null }>(
    `select max(waba_id) waba_id, max(payload->>'display_phone_number') display_phone from whatsapp_events where phone_number_id = $1`,
    [phoneNumberId],
  )
  await db.query(
    `insert into whatsapp_numbers (phone_number_id, user_id, ig_account_id, waba_id, display_phone) values ($1, $2, $3, $4, $5)
     on conflict (phone_number_id) do update set ig_account_id = excluded.ig_account_id`,
    [phoneNumberId, userId, accountId, seen?.waba_id ?? null, seen?.display_phone ?? null],
  )
  return true
}

export async function unlinkWhatsAppNumber(db: Db, userId: string, phoneNumberId: string) {
  await db.query(`delete from whatsapp_numbers where phone_number_id = $1 and user_id = $2`, [phoneNumberId, userId])
}
