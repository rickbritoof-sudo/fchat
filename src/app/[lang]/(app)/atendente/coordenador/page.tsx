import Link from "next/link"
import { Suspense } from "react"
import { ArrowLeftIcon, StickyNoteIcon } from "lucide-react"
import { Banner } from "@/components/mc/feedback"
import { Page, PageHeader } from "@/components/mc/page-header"
import { buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { fmt, intlLocale } from "@/lib/i18n/locale"
import { getDb } from "@/server/db"
import { env } from "@/server/env"
import { getT, pageTitle } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { listAgents } from "@/server/ai/agents"
import { userTimezone } from "@/server/ai/dm"
import { coordinatorOverview } from "@/server/coordinator-panel"
import { Drafts } from "./drafts"
import { Keys } from "./keys"

export const generateMetadata = pageTitle((t) => t.ai.coordTitle)

const usd = (n: number) => (n < 0.01 ? n.toFixed(3) : n.toFixed(2))

async function Content() {
  const [user, { t, locale }] = await Promise.all([requireUser(), getT()])
  const a = t.ai
  const db = await getDb()
  const [o, agents, tz] = await Promise.all([
    coordinatorOverview(db, user.id, !!env.coordinatorSecret()),
    listAgents(db, user.id),
    userTimezone(db, user.id),
  ])
  const when = (d: Date) => {
    try {
      return new Intl.DateTimeFormat(intlLocale(locale), { timeZone: tz, dateStyle: "short", timeStyle: "short" }).format(d)
    } catch {
      return new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "short", timeStyle: "short" }).format(d)
    }
  }
  return (
    <div className="grid gap-8">
      {o.configured ? (
        <Banner tone="success" title={a.coordOn}>
          {a.coordOnText}
        </Banner>
      ) : (
        <Banner tone="warning" title={a.coordOff}>
          {a.coordOffText}
        </Banner>
      )}

      <section aria-labelledby="coord-keys" className="grid gap-3">
        <h2 id="coord-keys" className="text-lg">
          {a.coordKeysTitle}
        </h2>
        <p className="text-sm text-muted-foreground">{a.coordKeysText}</p>
        <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
          <Keys
            apiUrl={`${env.publicUrl()}/api/coordinator/v1`}
            keys={o.keys.map((k) => ({ id: k.id, name: k.name, hint: k.hint, scope: k.scope, created: when(k.createdAt), lastUsed: k.lastUsedAt ? when(k.lastUsedAt) : null }))}
          />
        </div>
      </section>

      <section aria-labelledby="coord-learn" className="grid gap-3">
        <h2 id="coord-learn" className="text-lg">
          {a.coordLearnTitle}
        </h2>
        <div className="grid gap-2 rounded-md bg-card p-4 text-sm shadow-card sm:p-5">
          {(() => {
            const l = o.learning
            const discarded = Object.values(l.discarded).reduce((x, y) => x + y, 0)
            const lines = [
              l.activated.length && fmt(a.coordLearnActivated, { n: l.activated.length }),
              l.drafts && fmt(a.coordLearnDrafts, { n: l.drafts }),
              discarded && fmt(a.coordLearnDiscarded, { n: discarded }),
              l.consolidated && fmt(a.coordLearnConsolidated, { n: l.consolidated, max: 60 }),
              l.undone && fmt(a.coordLearnUndone, { n: l.undone }),
              ...l.overflow.map((x) => fmt(a.coordLearnOverflow, { agent: x.agent, n: x.lessons })),
            ].filter(Boolean) as string[]
            return (
              <>
                {lines.length === 0 ? <p className="text-muted-foreground">{a.coordLearnEmpty}</p> : <ul className="grid gap-1">{lines.map((x) => <li key={x}>{x}</li>)}</ul>}
                {l.activated.length > 0 && (
                  <ul className="mt-1 grid gap-1 border-t pt-2 text-muted-foreground">
                    {l.activated.map((x) => (
                      <li key={x.id} className="whitespace-pre-wrap">
                        • {x.text}
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )
          })()}
        </div>
      </section>

      <section aria-labelledby="coord-drafts" className="grid gap-3">
        <h2 id="coord-drafts" className="text-lg">
          {fmt(a.coordDraftsTitle, { n: o.drafts.length })}
        </h2>
        <p className="text-sm text-muted-foreground">{a.coordDraftsText}</p>
        <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
          <Drafts
            showAgent={agents.length > 1}
            drafts={o.drafts.map((d) => ({ id: d.id, kind: d.kind, question: d.question, answer: d.answer, when: when(d.createdAt), agent: d.agent }))}
          />
        </div>
      </section>

      <section aria-labelledby="coord-notes" className="grid gap-3">
        <h2 id="coord-notes" className="text-lg">
          {a.coordNotesTitle}
        </h2>
        <div className="grid gap-2 rounded-md bg-card p-4 shadow-card sm:p-5">
          {o.notes.length === 0 ? (
            <p className="rounded-md bg-muted/50 p-3 text-sm text-muted-foreground">{a.coordNotesEmpty}</p>
          ) : (
            <ul className="grid gap-2">
              {o.notes.map((n) => (
                <li key={n.id} className="grid gap-1 rounded-md border p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <StickyNoteIcon className="size-3.5" aria-hidden />
                    <Link href={`/inbox?c=${n.contactId}`} className="font-medium text-foreground hover:underline">
                      {n.contact ?? a.coordContactFallback}
                    </Link>
                    <span>· {when(n.at)}</span>
                  </div>
                  <p className="whitespace-pre-wrap">{n.text}</p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      <section aria-labelledby="coord-spend" className="grid gap-3">
        <h2 id="coord-spend" className="text-lg">
          {a.coordSpendTitle}
        </h2>
        <div className="grid gap-1 rounded-md bg-card p-4 text-sm shadow-card sm:p-5">
          <p>{fmt(a.coordSpendToday, { today: usd(o.spendTodayUsd) })}</p>
          <p className="text-muted-foreground">
            {o.monthlyBudgetUsd > 0
              ? fmt(a.spend, { spent: o.spendMonthUsd.toFixed(2), budget: o.monthlyBudgetUsd.toFixed(2) })
              : fmt(a.spendNoLimit, { spent: o.spendMonthUsd.toFixed(2) })}
          </p>
        </div>
      </section>
    </div>
  )
}

export default async function CoordinatorPage() {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader
        title={t.ai.coordTitle}
        description={t.ai.coordDescription}
        action={
          <Link href="/atendente" className={buttonVariants({ variant: "ghost" })}>
            <ArrowLeftIcon aria-hidden /> {t.ai.title}
          </Link>
        }
      />
      <Suspense fallback={<Skeleton className="h-96 bg-muted" />}>
        <Content />
      </Suspense>
    </Page>
  )
}
