// Pieces of the owner's report that sit on top of ownerReport: the previous period for
// comparison, the posts that brought the most people, and the CSV. Same rule as the report:
// only what the data records, one account at a time.

import type { Db } from "./db"
import type { AccountReport, OwnerPeriod } from "./owner-report"

/** The window just before `p`, with the same length. */
export function previousPeriod(p: OwnerPeriod): OwnerPeriod {
  const len = p.to.getTime() - p.from.getTime()
  return { from: new Date(p.from.getTime() - len), to: p.from }
}

/** Change in percent, or null when there is nothing before to compare with. */
export function changePct(now: number, before: number): number | null {
  if (before <= 0) return null
  return Math.round(((now - before) / before) * 100)
}

export type TopPost = { mediaId: string; contacts: number; leads: number }

/** Posts that were the first contact of people in the period, most people first. */
export async function topPosts(db: Db, accountId: string, p: OwnerPeriod, limit = 5): Promise<TopPost[]> {
  return db.query<TopPost>(
    `select c.source_post_id "mediaId", count(*)::int contacts,
            count(*) filter (where coalesce(btrim(c.email), '') <> '' or exists (
              select 1 from contact_field_values v join custom_fields f on f.id = v.field_id
              where v.contact_id = c.id and f.key in ('telefone', 'celular', 'whatsapp', 'email') and btrim(v.value) <> ''))::int leads
     from contacts c
     where c.ig_account_id = $1 and c.source_post_id is not null and c.first_message_at >= $2 and c.first_message_at < $3
     group by c.source_post_id order by count(*) desc, c.source_post_id limit $4`,
    [accountId, p.from, p.to, limit],
  )
}

const cell = (v: string | number) => {
  const s = String(v)
  // a cell that starts with = + - @ would run as a formula in a spreadsheet
  const safe = /^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s)) ? `'${s}` : s
  return /[",\n;]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe
}

/** The report of one account as CSV: metric, value, previous period, change in percent. */
export function reportCsv(r: AccountReport, prev: AccountReport, top: TopPost[], labels: Record<string, string>): string {
  const rows: (string | number)[][] = [["metric", "value", "previous_period", "change_pct"]]
  const add = (key: string, now: number, before: number) => rows.push([labels[key] ?? key, now, before, changePct(now, before) ?? ""])
  add("conversations", r.conversations, prev.conversations)
  add("comments", r.comments, prev.comments)
  add("newContacts", r.newContacts.total, prev.newContacts.total)
  add("leads", r.leads.total, prev.leads.total)
  add("handoffs", r.handoffs.total, prev.handoffs.total)
  for (const [k, n] of Object.entries(r.newContacts.bySource)) rows.push([`${labels.newContacts ?? "newContacts"} / ${labels[`origin_${k}`] ?? k}`, n, prev.newContacts.bySource[k] ?? 0, changePct(n, prev.newContacts.bySource[k] ?? 0) ?? ""])
  for (const [k, n] of Object.entries(r.leads.bySource)) rows.push([`${labels.leads ?? "leads"} / ${labels[`origin_${k}`] ?? k}`, n, prev.leads.bySource[k] ?? 0, changePct(n, prev.leads.bySource[k] ?? 0) ?? ""])
  for (const t of top) rows.push([`${labels.topPost ?? "post"} ${t.mediaId}: ${labels.contacts ?? "contacts"} / ${labels.leads ?? "leads"}`, t.contacts, t.leads, ""])
  return rows.map((r) => r.map(cell).join(",")).join("\n") + "\n"
}
