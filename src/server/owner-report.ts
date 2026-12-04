// The owner's report: what happened in each connected account over a period.
// Only counts that come straight from the data, nothing estimated:
//   conversations  people who wrote in the DM (inbound messages)
//   comments       comments received on the account's posts
//   newContacts    first touch in the period, by origin (contacts.source_channel)
//   leads          contacts who gave their data in a flow ("lead_captured"), by origin
//   automations    funnel steps of the comment → DM automations
//   funnel         open cards per stage now; won, lost and stage changes in the period
//   handoffs       conversations passed to a person, by reason
//   aiSpendUsd     AI cost of conversations with the account's contacts
// Accounts never mix. AI cost that is not tied to a contact (simulator, learning) is shown
// apart, as it belongs to no account.

import type { Db } from "./db"

/** Days are counted in the clinic's time zone, like the daily report. */
export const REPORT_TZ = "America/Sao_Paulo"

export type OwnerPeriod = { from: Date; to: Date }

export type AccountReport = {
  accountId: string
  username: string
  platform: string
  conversations: number
  comments: number
  newContacts: { total: number; bySource: Record<string, number> }
  leads: { total: number; bySource: Record<string, number> }
  automations: Record<"triggered" | "dm_sent" | "link_sent" | "link_clicked" | "lead_captured", number>
  funnel: {
    stages: { id: string; name: string; kind: string; open: number }[]
    won: number
    lost: number
    moved: number
  }
  handoffs: { total: number; byReason: Record<string, number> }
  aiSpendUsd: number
}

export type OwnerReport = {
  from: string
  to: string
  accounts: AccountReport[]
  /** AI cost with no contact (simulator, learning): it belongs to no account. */
  aiSpendWithoutAccountUsd: number
}

const STEPS = ["triggered", "dm_sent", "link_sent", "link_clicked", "lead_captured"] as const
const NO_SOURCE = "unknown"

function byKey(rows: { acc: string; k: string | null; n: number }[], acc: string) {
  const out: Record<string, number> = {}
  for (const r of rows) if (r.acc === acc) out[r.k ?? NO_SOURCE] = (out[r.k ?? NO_SOURCE] ?? 0) + r.n
  return out
}
const sum = (o: Record<string, number>) => Object.values(o).reduce((a, b) => a + b, 0)

/** The [from, to) window of the last `days` days, ending at the end of today in `tz`. */
export async function periodOf(db: Db, days: number, tz: string): Promise<OwnerPeriod> {
  const [p] = await db.query<{ from: Date; to: Date }>(
    `select ((d - ($1::int - 1))::timestamp at time zone $2) "from", ((d + 1)::timestamp at time zone $2) "to"
     from (select (now() at time zone $2)::date d) x`,
    [days, tz],
  )
  return p
}

export async function ownerReport(db: Db, userId: string, period: OwnerPeriod, accountId?: string): Promise<OwnerReport> {
  const { from, to } = period
  const accounts = await db.query<{ id: string; username: string; platform: string }>(
    `select id, username, coalesce(platform, 'instagram') platform from ig_accounts
     where user_id = $1 and ($2::uuid is null or id = $2) order by created_at`,
    [userId, accountId ?? null],
  )
  const ids = accounts.map((a) => a.id)
  if (!ids.length) return { from: from.toISOString(), to: to.toISOString(), accounts: [], aiSpendWithoutAccountUsd: 0 }
  const args = [ids, from, to]
  type Row = { acc: string; k: string | null; n: number }
  const [conv, comments, fresh, leads, steps, stages, closed, moved, handoffs, spend, [loose]] = await Promise.all([
    db.query<Row>(
      `select c.ig_account_id acc, null k, count(distinct m.contact_id)::int n
       from messages m join contacts c on c.id = m.contact_id
       where c.ig_account_id = any($1) and m.direction = 'in' and m.created_at >= $2 and m.created_at < $3
       group by c.ig_account_id`,
      args,
    ),
    db.query<Row>(
      `select ig_account_id acc, null k, count(*)::int n from comment_events
       where ig_account_id = any($1) and commented_at >= $2 and commented_at < $3 group by ig_account_id`,
      args,
    ),
    db.query<Row>(
      `select ig_account_id acc, source_channel k, count(*)::int n from contacts
       where ig_account_id = any($1) and first_message_at >= $2 and first_message_at < $3 group by 1, 2`,
      args,
    ),
    // one lead per contact, even if they went through two flows in the period
    db.query<Row>(
      `select c.ig_account_id acc, c.source_channel k, count(distinct e.contact_id)::int n
       from automation_events e join contacts c on c.id = e.contact_id
       where c.ig_account_id = any($1) and e.step = 'lead_captured' and e.created_at >= $2 and e.created_at < $3
       group by 1, 2`,
      args,
    ),
    db.query<Row>(
      `select a.ig_account_id acc, e.step k, count(*)::int n
       from automation_events e join automations a on a.id = e.automation_id
       where a.ig_account_id = any($1) and e.step = any($4) and e.created_at >= $2 and e.created_at < $3
       group by 1, 2`,
      [...args, STEPS],
    ),
    db.query<{ acc: string; id: string; name: string; kind: string; open: number }>(
      `select p.ig_account_id acc, s.id, s.name, s.kind,
         (select count(*)::int from crm_deals d where d.stage_id = s.id and d.status = 'open') open
       from crm_pipelines p join crm_stages s on s.pipeline_id = p.id
       where p.ig_account_id = any($1) order by s.position`,
      [ids],
    ),
    db.query<Row>(
      `select ig_account_id acc, status k, count(*)::int n from crm_deals
       where ig_account_id = any($1) and status in ('won', 'lost') and closed_at >= $2 and closed_at < $3 group by 1, 2`,
      args,
    ),
    db.query<Row>(
      `select d.ig_account_id acc, null k, count(*)::int n
       from crm_deal_activities x join crm_deals d on d.id = x.deal_id
       where d.ig_account_id = any($1) and x.kind in ('moved', 'won', 'lost', 'reopened') and x.created_at >= $2 and x.created_at < $3
       group by 1`,
      args,
    ),
    db.query<Row>(
      `select ig_account_id acc, coalesce(ai_handoff_reason, 'manual') k, count(*)::int n from contacts
       where ig_account_id = any($1) and ai_handoff_at >= $2 and ai_handoff_at < $3 group by 1, 2`,
      args,
    ),
    db.query<{ acc: string; usd: string | null }>(
      `select c.ig_account_id acc, sum(u.cost_usd) usd from ai_usage u join contacts c on c.id = u.contact_id
       where c.ig_account_id = any($1) and u.created_at >= $2 and u.created_at < $3 group by 1`,
      args,
    ),
    db.query<{ usd: string | null }>(
      `select sum(cost_usd) usd from ai_usage where user_id = $1 and contact_id is null and created_at >= $2 and created_at < $3`,
      [userId, from, to],
    ),
  ])
  const one = (rows: Row[], acc: string) => rows.find((r) => r.acc === acc)?.n ?? 0
  return {
    from: from.toISOString(),
    to: to.toISOString(),
    accounts: accounts.map((a) => {
      const fr = byKey(fresh, a.id)
      const ld = byKey(leads, a.id)
      const st = byKey(steps, a.id)
      const cl = byKey(closed, a.id)
      const hd = byKey(handoffs, a.id)
      return {
        accountId: a.id,
        username: a.username,
        platform: a.platform,
        conversations: one(conv, a.id),
        comments: one(comments, a.id),
        newContacts: { total: sum(fr), bySource: fr },
        leads: { total: sum(ld), bySource: ld },
        automations: Object.fromEntries(STEPS.map((s) => [s, st[s] ?? 0])) as AccountReport["automations"],
        funnel: {
          stages: stages.filter((s) => s.acc === a.id).map(({ id, name, kind, open }) => ({ id, name, kind, open })),
          won: cl.won ?? 0,
          lost: cl.lost ?? 0,
          moved: one(moved, a.id),
        },
        handoffs: { total: sum(hd), byReason: hd },
        aiSpendUsd: Number(spend.find((s) => s.acc === a.id)?.usd ?? 0),
      }
    }),
    aiSpendWithoutAccountUsd: Number(loose?.usd ?? 0),
  }
}
