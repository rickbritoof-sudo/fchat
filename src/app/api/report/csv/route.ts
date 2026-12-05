import { NextResponse, type NextRequest } from "next/server"
import { cookies } from "next/headers"
import { getDb } from "@/server/db"
import { SESSION_COOKIE, sessionUser } from "@/server/session"
import { getActionT } from "@/server/i18n"
import { ownerReport, periodOf, REPORT_TZ } from "@/server/owner-report"
import { previousPeriod, reportCsv, topPosts } from "@/server/report-extras"

// The owner's report of one account as a CSV file (Excel and Google Sheets open it).
export async function GET(req: NextRequest) {
  const user = await sessionUser((await cookies()).get(SESSION_COOKIE)?.value)
  const { t } = await getActionT()
  if (!user) return NextResponse.json({ error: t.ui.unauthorized }, { status: 401 })
  const accountId = req.nextUrl.searchParams.get("a") ?? ""
  const days = [1, 7, 30].find((d) => String(d) === req.nextUrl.searchParams.get("p")) ?? 7
  const db = await getDb()
  const period = await periodOf(db, days, REPORT_TZ)
  const [now, prev] = await Promise.all([ownerReport(db, user.id, period, accountId), ownerReport(db, user.id, previousPeriod(period), accountId)])
  if (!now.accounts[0] || !prev.accounts[0]) return NextResponse.json({ error: t.ui.accountGone }, { status: 404 })
  const top = await topPosts(db, accountId, period)
  const p = t.panel as Record<string, string>
  const labels: Record<string, string> = {
    conversations: p.conversations,
    comments: p.comments,
    newContacts: p.newContacts,
    leads: p.leads,
    handoffs: p.handoffs,
    topPost: p.topPosts,
    contacts: p.newContacts,
    ...Object.fromEntries(Object.entries(t.contacts as Record<string, string>).filter(([k]) => k.startsWith("origin_"))),
  }
  const csv = reportCsv(now.accounts[0], prev.accounts[0], top, labels)
  const name = `plugchat-${now.accounts[0].username}-${days}d-${period.from.toISOString().slice(0, 10)}.csv`.replace(/[^\w.-]/g, "_")
  return new NextResponse("﻿" + csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"` } })
}
