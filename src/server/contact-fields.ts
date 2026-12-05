// Tags and fields of contacts, for the dashboard. In the database they belong to each
// connected account (Instagram, Facebook page); here they are managed by name for all
// the user's accounts at once, which is what a clinic with one Instagram and one page expects.

import type { Db } from "./db"
import { accountFields, fieldKey, matchOption, MAX_FIELD_VALUE, seedDefaultFields, tagName, type FieldDef } from "./ai/contact-data"
import { isTagColor, type TagColor } from "../lib/tag-colors"

export type TagSummary = { name: string; contacts: number; byAi: number; color: string | null }

export const FIELD_TYPES = ["text", "number", "date", "boolean", "email", "url", "phone", "choice"] as const
export type FieldType = (typeof FIELD_TYPES)[number]

export async function listUserTags(db: Db, userId: string): Promise<TagSummary[]> {
  return db.query<TagSummary>(
    `select t.name, count(distinct ct.contact_id)::int contacts, count(distinct ct.contact_id) filter (where ct.by_ai)::int "byAi", min(t.color) color
     from tags t join ig_accounts a on a.id = t.ig_account_id
     left join contact_tags ct on ct.tag_id = t.id
     where a.user_id = $1 group by t.name order by count(distinct ct.contact_id) desc, t.name`,
    [userId],
  )
}

/** The user's fields by key, creating the default ones in accounts that have none. */
export async function listUserFields(db: Db, userId: string): Promise<(FieldDef & { filled: number })[]> {
  const accounts = await db.query<{ id: string }>(`select id from ig_accounts where user_id = $1`, [userId])
  for (const a of accounts) await accountFields(db, a.id)
  return db.query<FieldDef & { filled: number }>(
    `select f.key, min(f.label) label, min(f.type) type, (array_agg(f.options))[1] options, count(v.contact_id)::int filled
     from custom_fields f join ig_accounts a on a.id = f.ig_account_id
     left join contact_field_values v on v.field_id = f.id
     where a.user_id = $1 group by f.key order by min(f.created_at), f.key`,
    [userId],
  )
}

export type FieldError = "bad_label" | "exists" | "bad_options"

/** Options of a "choice" field: 2 to 12 distinct entries of up to 40 characters. */
export function cleanOptions(raw: string[]): string[] | null {
  const seen = new Set<string>()
  const out: string[] = []
  for (const o of raw) {
    const v = o.replace(/\s+/g, " ").trim().slice(0, 40)
    if (v && !seen.has(v.toLowerCase())) {
      seen.add(v.toLowerCase())
      out.push(v)
    }
  }
  return out.length >= 2 && out.length <= 12 ? out : null
}

export async function createUserField(db: Db, userId: string, label: string, type: FieldType = "text", rawOptions: string[] = []): Promise<FieldError | null> {
  if (!(FIELD_TYPES as readonly string[]).includes(type)) type = "text"
  const options = type === "choice" ? cleanOptions(rawOptions) : null
  if (type === "choice" && !options) return "bad_options"
  const l = label.trim().slice(0, 60)
  const key = fieldKey(l)?.slice(0, 40)
  if (!l || !key) return "bad_label"
  const accounts = await db.query<{ id: string }>(`select id from ig_accounts where user_id = $1`, [userId])
  const [dup] = await db.query(
    `select 1 from custom_fields f join ig_accounts a on a.id = f.ig_account_id where a.user_id = $1 and f.key = $2`,
    [userId, key],
  )
  if (dup) return "exists"
  for (const a of accounts) {
    await seedDefaultFields(db, a.id)
    await db.query(`insert into custom_fields (ig_account_id, key, label, type, options) values ($1, $2, $3, $4, $5::jsonb) on conflict do nothing`, [a.id, key, l, type, options ? JSON.stringify(options) : null])
  }
  return null
}

export async function renameUserField(db: Db, userId: string, key: string, label: string) {
  const l = label.trim().slice(0, 60)
  if (!l) return
  await db.query(
    `update custom_fields f set label = $3 from ig_accounts a where a.id = f.ig_account_id and a.user_id = $1 and f.key = $2`,
    [userId, key, l],
  )
}

export async function deleteUserField(db: Db, userId: string, key: string) {
  await db.query(`delete from custom_fields f using ig_accounts a where a.id = f.ig_account_id and a.user_id = $1 and f.key = $2`, [userId, key])
}

export async function createUserTag(db: Db, userId: string, name: string): Promise<string | null> {
  const n = tagName(name)
  if (!n) return null
  const accounts = await db.query<{ id: string }>(`select id from ig_accounts where user_id = $1`, [userId])
  for (const a of accounts) await db.query(`insert into tags (ig_account_id, name) values ($1, $2) on conflict do nothing`, [a.id, n])
  return n
}

/** Renames a tag; if the new name exists, the two are merged. */
export async function renameUserTag(db: Db, userId: string, from: string, to: string) {
  const n = tagName(to)
  if (!n || n === from) return
  const accounts = await db.query<{ id: string }>(`select id from ig_accounts where user_id = $1`, [userId])
  await db.tx(async (q) => {
    for (const a of accounts) {
      const [old] = await q.query<{ id: string }>(`select id from tags where ig_account_id = $1 and name = $2`, [a.id, from])
      if (!old) continue
      const [target] = await q.query<{ id: string }>(`select id from tags where ig_account_id = $1 and name = $2`, [a.id, n])
      if (!target) {
        await q.query(`update tags set name = $2 where id = $1`, [old.id, n])
        continue
      }
      await q.query(
        `insert into contact_tags (contact_id, tag_id, by_ai) select contact_id, $2, by_ai from contact_tags where tag_id = $1 on conflict do nothing`,
        [old.id, target.id],
      )
      await q.query(`delete from tags where id = $1`, [old.id])
    }
  })
}

/** Sets (or clears, with null) the color of a tag, in all of the user's accounts. */
export async function setUserTagColor(db: Db, userId: string, name: string, color: TagColor | null) {
  if (color !== null && !isTagColor(color)) return
  await db.query(`update tags t set color = $3 from ig_accounts a where a.id = t.ig_account_id and a.user_id = $1 and t.name = $2`, [userId, name, color])
}

export async function deleteUserTag(db: Db, userId: string, name: string) {
  await db.query(`delete from tags t using ig_accounts a where a.id = t.ig_account_id and a.user_id = $1 and t.name = $2`, [userId, name])
}

// ─── one contact ─────────────────────────────────────────────────────────

/** The contact's account, only if it belongs to the user. */
async function contactAccount(db: Db, userId: string, contactId: string): Promise<string | null> {
  const [r] = await db.query<{ account_id: string }>(
    `select c.ig_account_id account_id from contacts c join ig_accounts a on a.id = c.ig_account_id where c.id = $1 and a.user_id = $2`,
    [contactId, userId],
  )
  return r?.account_id ?? null
}

/** A value typed by a person: the AI will not change it. Empty removes it. */
export async function setContactField(db: Db, userId: string, contactId: string, key: string, value: string): Promise<boolean> {
  const accountId = await contactAccount(db, userId, contactId)
  if (!accountId) return false
  await accountFields(db, accountId)
  const [f] = await db.query<{ id: string; type: string; options: string[] | null }>(
    `select id, type, options from custom_fields where ig_account_id = $1 and key = $2`,
    [accountId, key],
  )
  if (!f) return false
  let v = value.replace(/\s+/g, " ").trim().slice(0, MAX_FIELD_VALUE)
  if (v && f.type === "choice") {
    const o = matchOption(f.options, v)
    if (!o) return false
    v = o
  }
  if (!v) {
    await db.query(`delete from contact_field_values where contact_id = $1 and field_id = $2`, [contactId, f.id])
    return true
  }
  await db.query(
    `insert into contact_field_values (contact_id, field_id, value, by_ai) values ($1, $2, $3, false)
     on conflict (contact_id, field_id) do update set value = excluded.value, by_ai = false, updated_at = now()`,
    [contactId, f.id, v],
  )
  return true
}

export async function addContactTag(db: Db, userId: string, contactId: string, name: string): Promise<boolean> {
  const accountId = await contactAccount(db, userId, contactId)
  const n = tagName(name)
  if (!accountId || !n) return false
  const [tag] = await db.query<{ id: string }>(
    `insert into tags (ig_account_id, name) values ($1, $2) on conflict (ig_account_id, name) do update set name = excluded.name returning id`,
    [accountId, n],
  )
  await db.query(`insert into contact_tags (contact_id, tag_id, by_ai) values ($1, $2, false) on conflict do nothing`, [contactId, tag.id])
  await db.query(`delete from contact_tags_removed where contact_id = $1 and tag_name = $2`, [contactId, n])
  return true
}

/** Removes a tag from the contact and remembers it, so the AI does not add it back. */
export async function removeContactTag(db: Db, userId: string, contactId: string, name: string): Promise<boolean> {
  const accountId = await contactAccount(db, userId, contactId)
  if (!accountId) return false
  await db.query(`delete from contact_tags ct using tags t where t.id = ct.tag_id and ct.contact_id = $1 and t.name = $2`, [contactId, name])
  await db.query(`insert into contact_tags_removed (contact_id, tag_name) values ($1, $2) on conflict do nothing`, [contactId, name])
  return true
}

// ─── contacts list ───────────────────────────────────────────────────────

export type ContactWithData = {
  id: string
  username: string | null
  igsid: string
  name: string | null
  profile_pic_url: string | null
  follows_business: boolean | null
  last_inbound_at: Date | null
  created_at: Date
  account: string
  platform: string | null
  ai_summary: string | null
  whatsapp_sent_at: Date | null
  source_channel: string | null
  source_post_id: string | null
  source_keyword: string | null
  source_intent: string | null
  first_message_at: Date | null
  fields: Record<string, string>
  tags: string[]
}

export async function listContactsWithData(
  db: Db,
  userId: string,
  opts: { q?: string; tag?: string; source?: string; email?: boolean; optIn?: boolean; limit?: number } = {},
) {
  const q = (opts.q ?? "").trim().slice(0, 60)
  const tag = (opts.tag ?? "").trim()
  const source = (opts.source ?? "").trim()
  return db.query<ContactWithData>(
    `select c.id, c.username, c.igsid, c.name, c.profile_pic_url, c.follows_business, c.last_inbound_at, c.created_at, acc.username account, case when acc.platform = 'instagram_fb' then 'instagram' else acc.platform end platform,
       c.ai_summary, c.whatsapp_sent_at,
       c.source_channel, c.source_post_id, c.source_keyword, c.source_intent, c.first_message_at,
       coalesce((select jsonb_object_agg(f.key, v.value) from contact_field_values v join custom_fields f on f.id = v.field_id
                 where v.contact_id = c.id), '{}'::jsonb) fields,
       coalesce((select array_agg(t.name order by ct.created_at) from contact_tags ct join tags t on t.id = ct.tag_id
                 where ct.contact_id = c.id), '{}') tags
     from contacts c join ig_accounts acc on acc.id = c.ig_account_id
     where acc.user_id = $1
       and ($2 = '' or c.username ilike '%' || $2 || '%' or c.name ilike '%' || $2 || '%'
            or exists (select 1 from contact_field_values v where v.contact_id = c.id and v.value ilike '%' || $2 || '%'))
       and ($3 = '' or exists (select 1 from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = c.id and t.name = $3))
       and ($5 = '' or c.source_channel = $5)
       and (not $7::boolean or c.email_status = 'opted_in')
       and (not $6::boolean or coalesce(btrim(c.email), '') <> '' or exists (
            select 1 from contact_field_values v join custom_fields f on f.id = v.field_id
            where v.contact_id = c.id and f.key = 'email' and btrim(v.value) <> ''))
     order by coalesce(c.last_message_at, c.created_at) desc
     limit $4`,
    [userId, q, tag, opts.limit ?? 200, source, !!opts.email, !!opts.optIn],
  )
}

/** How many contacts came from each channel, for the origin filter. */
export async function listOriginCounts(db: Db, userId: string): Promise<{ channel: string; contacts: number }[]> {
  return db.query<{ channel: string; contacts: number }>(
    `select c.source_channel channel, count(*)::int contacts
     from contacts c join ig_accounts a on a.id = c.ig_account_id
     where a.user_id = $1 and c.source_channel is not null
     group by c.source_channel order by count(*) desc`,
    [userId],
  )
}
