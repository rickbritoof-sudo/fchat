import Link from "next/link"
import { Suspense } from "react"
import { ChartColumnIcon, DownloadIcon } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/mc/feedback"
import { Page, PageHeader } from "@/components/mc/page-header"
import { StatTile } from "@/components/mc/stats"
import { cn } from "@/lib/utils"
import { fmt } from "@/lib/i18n/locale"
import { getDb } from "@/server/db"
import { getT, pageTitle } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { isSourceChannel } from "@/server/contact-origin"
import { ownerReport, periodOf, REPORT_TZ } from "@/server/owner-report"
import { changePct, previousPeriod, topPosts } from "@/server/report-extras"
import { loadFeed } from "@/server/post-feed"

export const generateMetadata = pageTitle((t) => t.panel.title)

type Params = { a?: string; p?: string }
const PERIODS = [1, 7, 30] as const

function Pills({ items }: { items: { href: string; label: string; on: boolean }[] }) {
  return (
    <nav className="flex flex-wrap gap-1">
      {items.map((i) => (
        <Link
          key={i.href}
          href={i.href}
          aria-current={i.on ? "page" : undefined}
          className={cn("rounded-full border px-3 py-1 text-sm hover:bg-muted", i.on && "border-primary bg-primary text-primary-foreground hover:bg-primary-hover")}
        >
          {i.label}
        </Link>
      ))}
    </nav>
  )
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid content-start gap-2 rounded-md bg-card p-4 shadow-card">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  )
}

function Rows({ rows, empty }: { rows: [string, number][]; empty: string }) {
  if (!rows.length) return <p className="text-sm text-muted-foreground">{empty}</p>
  return (
    <ul className="grid gap-1 text-sm">
      {rows.map(([label, n]) => (
        <li key={label} className="flex justify-between gap-4">
          <span>{label}</span>
          <span className="tabular-nums">{n}</span>
        </li>
      ))}
    </ul>
  )
}

async function Panel({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams
  const user = await requireUser()
  const db = await getDb()
  const { t: all } = await getT()
  const t = all.panel
  const accounts = await db.query<{ id: string; username: string; platform: string }>(
    `select id, username, platform from ig_accounts where user_id = $1 order by created_at`,
    [user.id],
  )
  if (!accounts.length) return <EmptyState icon={ChartColumnIcon} illustration="chat" title={t.title} description={t.noAccounts} />
  const account = accounts.find((a) => a.id === q.a) ?? accounts[0]
  const days = PERIODS.find((d) => String(d) === q.p) ?? 7
  const period = await periodOf(db, days, REPORT_TZ)
  const [report, before, top] = await Promise.all([
    ownerReport(db, user.id, period, account.id),
    ownerReport(db, user.id, previousPeriod(period), account.id),
    topPosts(db, account.id, period),
  ])
  const r = report.accounts[0]
  const b = before.accounts[0]
  const d = (now: number, was: number) => changePct(now, was) ?? undefined
  // thumbnails and captions come from the account's feed when Meta answers; without them the post shows its id
  const feed = top.length ? await loadFeed(db, user.id, account.id) : null
  const feedById = new Map(feed?.ok ? feed.items.map((i) => [i.id, i]) : [])
  const origin = (k: string) => (isSourceChannel(k) ? all.contacts[`origin_${k}`] : t.originUnknown)
  const sorted = (o: Record<string, number>, label: (k: string) => string) =>
    Object.entries(o)
      .sort((a, b) => b[1] - a[1])
      .map(([k, n]) => [label(k), n] as [string, number])
  const reason = (k: string) => (t as Record<string, string>)[`reason_${k}`] ?? k
  const href = (a: string, p: number) => `/painel?a=${a}&p=${p}`
  const usd = (n: number) => n.toFixed(2)

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {accounts.length > 1 ? (
          <Pills
            items={accounts.map((a) => ({
              href: href(a.id, days),
              label: `@${a.username} · ${a.platform === "facebook" ? "Facebook" : a.platform === "whatsapp" ? "WhatsApp" : "Instagram"}`,
              on: a.id === account.id,
            }))}
          />
        ) : (
          <span className="text-sm text-muted-foreground">@{account.username}</span>
        )}
        <div className="flex flex-wrap items-center gap-2">
        <a href={`/api/report/csv?a=${account.id}&p=${days}`} className="inline-flex items-center gap-1.5 rounded-full bg-muted px-3 py-1 text-sm font-medium hover:bg-accent">
          <DownloadIcon className="size-4" aria-hidden /> {t.exportCsv}
        </a>
        <Pills items={PERIODS.map((d) => ({ href: href(account.id, d), label: d === 1 ? t.periodToday : d === 7 ? t.period7 : t.period30, on: d === days }))} />
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <StatTile label={t.conversations} value={r.conversations} delta={d(r.conversations, b.conversations)} />
        <StatTile label={t.comments} value={r.comments} delta={d(r.comments, b.comments)} />
        <StatTile label={t.newContacts} value={r.newContacts.total} delta={d(r.newContacts.total, b.newContacts.total)} />
        <StatTile label={t.leads} value={r.leads.total} delta={d(r.leads.total, b.leads.total)} />
        <StatTile label={t.handoffs} value={r.handoffs.total} delta={d(r.handoffs.total, b.handoffs.total)} />
        <div className="grid gap-1 rounded-md bg-card p-4 shadow-card">
          <span className="text-xs text-muted-foreground">{t.aiSpend}</span>
          <span className="text-xl tabular-nums">{usd(r.aiSpendUsd)}</span>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        <Card title={`${t.newContacts}: ${t.byOrigin.toLowerCase()}`}>
          <Rows rows={sorted(r.newContacts.bySource, origin)} empty={t.nothing} />
        </Card>
        <Card title={t.leadsByOrigin}>
          <Rows rows={sorted(r.leads.bySource, origin)} empty={t.nothing} />
        </Card>
        <Card title={t.captureFunnel}>
          {[
            [t.comments, r.comments],
            [t.stepDmSent, r.automations.dm_sent],
            [t.stepLeadCaptured, r.automations.lead_captured],
          ].map(([label, n]) => {
            const max = Math.max(r.comments, r.automations.dm_sent, r.automations.lead_captured, 1)
            return (
              <div key={String(label)} className="grid gap-1 text-sm">
                <div className="flex justify-between gap-4">
                  <span>{label}</span>
                  <span className="tabular-nums">{n}</span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${Math.round((Number(n) / max) * 100)}%` }} />
                </div>
              </div>
            )
          })}
          <p className="text-xs text-muted-foreground">{t.captureFunnelNote}</p>
        </Card>
        <Card title={t.topPosts}>
          {!top.length ? (
            <p className="text-sm text-muted-foreground">{t.nothing}</p>
          ) : (
            <ul className="grid gap-2">
              {top.map((tp) => {
                const it = feedById.get(tp.mediaId)
                return (
                  <li key={tp.mediaId} className="flex items-center gap-3 text-sm">
                    <span className="size-10 shrink-0 overflow-hidden rounded-lg bg-muted">
                      {it?.thumbnail && (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img src={it.thumbnail} alt="" className="size-full object-cover" loading="lazy" referrerPolicy="no-referrer" />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{it?.caption || it?.permalink || tp.mediaId}</span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{fmt(t.topPostCounts, { contacts: tp.contacts, leads: tp.leads })}</span>
                  </li>
                )
              })}
            </ul>
          )}
        </Card>
        <Card title={t.automations}>
          <Rows
            rows={[
              [t.stepTriggered, r.automations.triggered],
              [t.stepDmSent, r.automations.dm_sent],
              [t.stepLeadCaptured, r.automations.lead_captured],
              [t.stepLinkSent, r.automations.link_sent],
              [t.stepLinkClicked, r.automations.link_clicked],
            ]}
            empty={t.nothing}
          />
        </Card>
        <Card title={t.funnel}>
          <Rows rows={r.funnel.stages.map((s) => [s.name, s.open] as [string, number])} empty={t.nothing} />
          <p className="text-xs text-muted-foreground">
            {fmt(t.funnelWon, { n: r.funnel.won })} · {fmt(t.funnelLost, { n: r.funnel.lost })} · {fmt(t.funnelMoved, { n: r.funnel.moved })}
          </p>
        </Card>
        <Card title={t.handoffReasons}>
          <Rows rows={sorted(r.handoffs.byReason, reason)} empty={t.nothing} />
        </Card>
      </div>
      {report.aiSpendWithoutAccountUsd > 0 && <p className="text-xs text-muted-foreground">{fmt(t.spendLoose, { n: usd(report.aiSpendWithoutAccountUsd) })}</p>}
    </div>
  )
}

export default async function PanelPage({ searchParams }: PageProps<"/[lang]/painel">) {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader title={t.panel.title} description={t.panel.description} />
      <Suspense fallback={<Skeleton className="h-64 bg-muted" />}>
        <Panel searchParams={searchParams as Promise<Params>} />
      </Suspense>
    </Page>
  )
}
