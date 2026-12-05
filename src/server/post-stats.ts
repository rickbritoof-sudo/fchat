// What came out of each Instagram post, from our own records (no Meta insights call):
// comments we saw, contacts whose first contact was that post, how many of them left a
// phone or e-mail, and the automations attached to it. Always inside one account.

import type { Db } from "./db"

export type PostStat = { comments: number; contacts: number; leads: number; automations: string[] }

const empty = (): PostStat => ({ comments: 0, contacts: 0, leads: 0, automations: [] })

export async function postStats(db: Db, accountId: string, mediaIds: string[]): Promise<Record<string, PostStat>> {
  const out: Record<string, PostStat> = Object.fromEntries(mediaIds.map((id) => [id, empty()]))
  if (!mediaIds.length) return out
  const [comments, contacts, triggers] = await Promise.all([
    db.query<{ media_id: string; n: number }>(
      `select media_id, count(*)::int n from comment_events where ig_account_id = $1 and media_id = any($2::text[]) group by media_id`,
      [accountId, mediaIds],
    ),
    db.query<{ source_post_id: string; n: number; leads: number }>(
      `select c.source_post_id, count(*)::int n,
              count(*) filter (where coalesce(btrim(c.email), '') <> '' or exists (
                select 1 from contact_field_values v join custom_fields f on f.id = v.field_id
                where v.contact_id = c.id and f.key in ('telefone', 'celular', 'whatsapp', 'email') and btrim(v.value) <> ''))::int leads
       from contacts c where c.ig_account_id = $1 and c.source_post_id = any($2::text[]) group by c.source_post_id`,
      [accountId, mediaIds],
    ),
    db.query<{ media_id: string | null; media_ids: string[]; name: string }>(
      `select t.media_id, t.media_ids, a.name from triggers t join automations a on a.id = t.automation_id
       where a.ig_account_id = $1 and t.is_active and (t.media_id = any($2::text[]) or t.media_ids && $2::text[])`,
      [accountId, mediaIds],
    ),
  ])
  for (const r of comments) out[r.media_id].comments = r.n
  for (const r of contacts) {
    out[r.source_post_id].contacts = r.n
    out[r.source_post_id].leads = r.leads
  }
  for (const t of triggers)
    for (const id of new Set([t.media_id, ...t.media_ids])) {
      if (id && out[id] && !out[id].automations.includes(t.name)) out[id].automations.push(t.name)
    }
  return out
}
