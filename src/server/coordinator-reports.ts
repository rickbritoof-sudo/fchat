// Coordinator API: weekly and monthly reports, the owner's report over a longer window.
//
//   GET /report/weekly?date=YYYY-MM-DD&accountId=    the 7 days ending on `date` (default today)
//   GET /report/monthly?month=YYYY-MM&accountId=     that calendar month (default: this one, until today)
//
// Each answer has the window, the same window one length earlier, and for every account the
// change in percent between the two (null when there was nothing before). Accounts are never
// mixed: the CRM, the funnel and the numbers belong to each connected account.

import type { Db } from "./db"
import { fail, type Res } from "./coordinator-agents"
import { ownerReport, REPORT_TZ, type AccountReport, type OwnerPeriod } from "./owner-report"
import { changePct, previousPeriod } from "./report-extras"

const UUID = /^[0-9a-f-]{36}$/i

type Win = OwnerPeriod & { label: string }

async function windowOf(db: Db, kind: "weekly" | "monthly", q: URLSearchParams): Promise<Win | Res> {
  if (kind === "weekly") {
    const date = q.get("date")
    if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(422, "validation", "date must be YYYY-MM-DD")
    const [w] = await db
      .query<{ d: string; from: Date; to: Date }>(
        `select d::text d, ((d - 6)::timestamp at time zone $2) "from", ((d + 1)::timestamp at time zone $2) "to"
         from (select coalesce($1::date, (now() at time zone $2)::date) d) x`,
        [date, REPORT_TZ],
      )
      .catch(() => [undefined])
    if (!w) return fail(422, "validation", "invalid date")
    return { from: w.from, to: w.to, label: `7 days ending ${w.d}` }
  }
  const month = q.get("month")
  if (month !== null && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return fail(422, "validation", "month must be YYYY-MM")
  const [w] = await db.query<{ m: string; from: Date; to: Date }>(
    `select to_char(m, 'YYYY-MM') m, (m::timestamp at time zone $2) "from", ((m + interval '1 month')::date::timestamp at time zone $2) "to"
     from (select date_trunc('month', coalesce(($1 || '-01')::date, (now() at time zone $2)::date))::date m) x`,
    [month, REPORT_TZ],
  )
  // the current month stops at the end of today, so it is compared with a window of the same length
  const [now] = await db.query<{ to: Date }>(`select (((now() at time zone $1)::date + 1)::timestamp at time zone $1) "to"`, [REPORT_TZ])
  const to = now.to < w.to ? now.to : w.to
  return { from: w.from, to, label: `month ${w.m}${to < w.to ? " (until today)" : ""}` }
}

function changes(now: AccountReport, before: AccountReport | undefined) {
  const b = before
  return {
    conversations: changePct(now.conversations, b?.conversations ?? 0),
    comments: changePct(now.comments, b?.comments ?? 0),
    newContacts: changePct(now.newContacts.total, b?.newContacts.total ?? 0),
    leads: changePct(now.leads.total, b?.leads.total ?? 0),
    handoffs: changePct(now.handoffs.total, b?.handoffs.total ?? 0),
    won: changePct(now.funnel.won, b?.funnel.won ?? 0),
    aiSpendUsd: changePct(now.aiSpendUsd, b?.aiSpendUsd ?? 0),
  }
}

export async function periodReportRead(db: Db, userId: string, kind: "weekly" | "monthly", q: URLSearchParams): Promise<Res> {
  const w = await windowOf(db, kind, q)
  if ("status" in w && "body" in w) return w as Res
  const win = w as Win
  const accountId = q.get("accountId")
  if (accountId !== null && !UUID.test(accountId)) return fail(422, "validation", "accountId must be an account id (see GET /accounts)")
  const prev = previousPeriod(win)
  const [cur, before] = await Promise.all([ownerReport(db, userId, win, accountId ?? undefined), ownerReport(db, userId, prev, accountId ?? undefined)])
  if (accountId && !cur.accounts.length) return fail(404, "not_found", "account not found")
  const prevBy = new Map(before.accounts.map((a) => [a.accountId, a]))
  return {
    status: 200,
    body: {
      kind,
      label: win.label,
      period: { from: win.from.toISOString(), to: win.to.toISOString() },
      previousPeriod: { from: prev.from.toISOString(), to: prev.to.toISOString() },
      accounts: cur.accounts.map((a) => ({ ...a, changePct: changes(a, prevBy.get(a.accountId)), previous: prevBy.get(a.accountId) ?? null })),
      spendWithoutAccountUsd: cur.aiSpendWithoutAccountUsd,
    },
  }
}
