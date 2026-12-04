import Link from "next/link"
import { Suspense } from "react"
import { Skeleton } from "@/components/ui/skeleton"
import { Button, buttonVariants } from "@/components/ui/button"
import { Banner } from "@/components/mc/feedback"
import { Page, PageHeader } from "@/components/mc/page-header"
import { cn } from "@/lib/utils"
import { fmt, intlLocale } from "@/lib/i18n/locale"
import { getDb } from "@/server/db"
import { env } from "@/server/env"
import { secrets } from "@/server/config"
import { getT, pageTitle } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { ADS_LEVELS, ADS_PERIODS, AdsError, adsApp, adsReport, adsState, httpAds, lastConnectDetail, type AdsLevel, type AdsPeriod, type CampaignRow } from "@/server/meta-ads"
import { decideAdAction, disconnectAction, linkAction, saveConfigAction, savePolicyAction } from "./actions"
import { AUTONOMY, getPolicy, listActions } from "@/server/meta-ads-policy"
import { CopyField } from "../conectar/conectar-client"
import { REPORT_TZ } from "@/server/owner-report"

export const generateMetadata = pageTitle((t) => t.ads.title)

type Params = { ad?: string; p?: string; error?: string; lvl?: string; c?: string; s?: string; linked?: string }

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

async function Ads({ searchParams }: { searchParams: Promise<Params> }) {
  const q = await searchParams
  const user = await requireUser()
  const db = await getDb()
  const { locale, t: all } = await getT()
  const t = all.ads
  const errorText = (k: string) => (t as Record<string, string>)[`err_${k}`]
  const state = await adsState(db, user.id)
  const banner = q.error && errorText(q.error) ? <Banner tone="warning" title={errorText(q.error)} /> : null

  if (!state.connected) {
    const app = await adsApp()
    const configId = app?.configId ?? ""
    const detail = q.error ? await lastConnectDetail() : null
    return (
      <div className="grid gap-4">
        {banner}
        {detail && (
          <section className="grid max-w-xl gap-1 rounded-md bg-card p-5 text-sm shadow-card">
            <h2 className="font-semibold">{fmt(t.detailTitle, { at: new Date(detail.at).toLocaleString(intlLocale(locale), { timeZone: REPORT_TZ, dateStyle: "short", timeStyle: "short" }) })}</h2>
            {detail.step === "granted" && <p>{t.detailNoAdsRead}</p>}
            {detail.step === "granted" && detail.tokenType === "SYSTEM_USER" && <p className="font-medium">{t.detailSystemUser}</p>}
            <p>{fmt(t.detailGranted, { list: detail.granted.length ? detail.granted.join(", ") : t.detailNone })}</p>
            {detail.tokenType && <p>{fmt(t.detailType, { type: detail.tokenType })}</p>}
            {detail.message && <p className="text-muted-foreground">{fmt(t.detailMessage, { message: detail.code ? `(#${detail.code}) ${detail.message}` : detail.message })}</p>}
          </section>
        )}
        {!app && !q.error && <Banner tone="warning" title={t.err_config} />}
        {app?.needsConfig && q.error !== "adsconfig" && <Banner tone="warning" title={t.err_adsconfig} />}
        {app?.sameAsLogin && <Banner tone="warning" title={t.err_sameaslogin} />}
        <section className="grid max-w-xl gap-3 rounded-md bg-card p-5 shadow-card">
          <h2 className="font-semibold">{t.setupTitle}</h2>
          <ol className="grid list-decimal gap-3 pl-5 text-sm">
            <li className="grid gap-2">
              {t.setupStep1}
              <CopyField label={t.setupCallback} value={`${env.publicUrl()}/api/meta-ads/callback`} />
            </li>
            <li>{t.setupStep2}</li>
            <li>{t.setupStep3}</li>
            <li>{t.setupStep4}</li>
          </ol>
        </section>
        {app && (
          <form action={saveConfigAction} className="grid max-w-xl gap-2 rounded-md bg-card p-5 shadow-card">
            <label className="grid gap-1.5 text-sm font-medium">
              {t.configLabel}
              <input name="configId" defaultValue={configId} inputMode="numeric" className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-normal" />
            </label>
            <p className="text-xs text-muted-foreground">{t.configHint}</p>
            <Button size="sm" type="submit" className="w-fit">
              {t.configSave}
            </Button>
          </form>
        )}
        <section className="grid max-w-xl gap-3 rounded-md bg-card p-5 shadow-card">
          <h2 className="font-semibold">{t.connectTitle}</h2>
          <p className="text-sm text-muted-foreground">{t.connectText}</p>
          <a href="/api/meta-ads/connect" className={cn(buttonVariants(), "w-fit")}>
            {t.connect}
          </a>
          <p className="text-xs text-muted-foreground">{t.readOnly}</p>
        </section>
      </div>
    )
  }

  const igAccounts = await db.query<{ id: string; username: string }>(`select id, username from ig_accounts where user_id = $1 order by created_at`, [user.id])
  const current = state.accounts.find((a) => a.id === q.ad) ?? state.accounts[0]
  const period: AdsPeriod = (ADS_PERIODS as readonly string[]).includes(q.p ?? "") ? (q.p as AdsPeriod) : "last_7d"
  const level: AdsLevel = (ADS_LEVELS as readonly string[]).includes(q.lvl ?? "") ? (q.lvl as AdsLevel) : "campaign"
  const numId = (v?: string) => (v && /^\d{1,30}$/.test(v) ? v : null)
  const filterCampaign = level === "campaign" ? null : numId(q.c)
  const filterAdset = level === "ad" ? numId(q.s) : null
  const href = (ad: string, p: AdsPeriod, lvl: AdsLevel = level, c: string | null = filterCampaign, s: string | null = filterAdset) =>
    `/anuncios?ad=${ad}&p=${p}${lvl === "campaign" ? "" : `&lvl=${lvl}`}${c && lvl !== "campaign" ? `&c=${c}` : ""}${s && lvl === "ad" ? `&s=${s}` : ""}`
  const dateFmt = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: "medium" })
  const money = (n: number, currency: string | null) =>
    currency ? new Intl.NumberFormat(intlLocale(locale), { style: "currency", currency }).format(n) : n.toFixed(2)
  const int = (n: number) => n.toLocaleString(intlLocale(locale))

  const [policy, actions] = current ? await Promise.all([getPolicy(db, user.id, current.id), listActions(db, user.id, current.id, 30)]) : [null, []]
  let report: Awaited<ReturnType<typeof adsReport>> | null = null
  let failure: string | null = null
  if (current) {
    try {
      report = await adsReport({ db, ads: httpAds(env.apiVersion()), encKey: await secrets.tokenEncKey() }, user.id, current.id, period, {
        level,
        campaignId: filterCampaign,
        adsetId: filterAdset,
      })
    } catch (e) {
      failure = e instanceof AdsError ? (e.kind === "other" ? fmt(t.err_other, { message: e.message.slice(0, 200) }) : errorText(e.kind)) : fmt(t.err_other, { message: "" })
    }
  }
  const resultLabel = (r: CampaignRow["result"]) =>
    !r ? "—" : `${int(r.count)} ${r.type.includes("messaging") ? t.result_messaging : r.type === "link_click" ? t.result_link_click : t.result_lead}`
  const budget = (c: CampaignRow, cur: string | null) =>
    c.dailyBudget != null ? fmt(t.budgetDaily, { n: money(c.dailyBudget, cur) }) : c.lifetimeBudget != null ? fmt(t.budgetLifetime, { n: money(c.lifetimeBudget, cur) }) : t.budgetAdSets

  return (
    <div className="grid gap-4">
      {banner}
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <span>{fmt(t.connectedAs, { name: state.name ?? "Meta", date: state.expiresAt ? dateFmt.format(state.expiresAt) : "—" })}</span>
        <div className="flex gap-2">
          <a href="/api/meta-ads/connect" className={buttonVariants({ size: "sm", variant: "outline" })}>
            {t.reconnect}
          </a>
          <form action={disconnectAction}>
            <Button size="sm" variant="ghost" type="submit">
              {t.disconnect}
            </Button>
          </form>
        </div>
      </div>

      {!state.canCreate && <Banner tone="info" title={t.noCreate} />}
      {state.accounts.length > 1 && (
        <Pills items={state.accounts.map((a) => ({ href: href(a.id, period), label: a.name || a.id, on: a.id === current?.id }))} />
      )}

      {q.linked && <Banner tone={q.linked === "1" ? "success" : "warning"} title={q.linked === "1" ? t.linkedOk : t.linkedFail} />}
      {current && (
        <form action={linkAction} className="flex flex-wrap items-end gap-2 rounded-md bg-card p-4 shadow-card">
          <input type="hidden" name="adAccountId" value={current.id} />
          <label className="grid gap-1 text-sm font-medium">
            {t.linkTo} · {current.name || current.id}
            <select key={`${current.id}:${current.igAccountId ?? ""}`} name="igAccountId" defaultValue={current.igAccountId ?? ""} className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-normal">
              <option value="">{t.notLinked}</option>
              {igAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  @{a.username}
                </option>
              ))}
            </select>
          </label>
          <Button size="sm" type="submit">
            {t.link}
          </Button>
          <p className="basis-full text-xs text-muted-foreground">{t.linkHint}</p>
        </form>
      )}

      {current && (
        <div className="flex flex-wrap items-center gap-3">
          <Pills
            items={ADS_PERIODS.map((p) => ({ href: href(current.id, p), label: p === "today" ? t.periodToday : p === "last_7d" ? t.period7 : t.period30, on: p === period }))}
          />
          <Pills
            items={ADS_LEVELS.map((l) => ({
              href: href(current.id, period, l),
              label: l === "campaign" ? t.levelCampaign : l === "adset" ? t.levelAdset : t.levelAd,
              on: l === level,
            }))}
          />
          {(filterCampaign || filterAdset) && (
            <Link href={href(current.id, period, level, null, null)} className="text-sm text-muted-foreground underline">
              {fmt(t.filteredBy, { name: filterAdset ?? filterCampaign ?? "" })} · {t.clearFilter}
            </Link>
          )}
        </div>
      )}

      {failure && <Banner tone="warning" title={failure} />}
      {report && current && "rows" in report && (
        <>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            {[
              [t.spend, money(report.totals.spend, report.currency)],
              [t.leads, int(report.totals.leads)],
              [t.costPerLead, report.totals.costPerLead != null ? money(report.totals.costPerLead, report.currency) : "—"],
              [t.conversations, int(report.totals.conversations)],
              [t.costPerConversation, report.totals.costPerConversation != null ? money(report.totals.costPerConversation, report.currency) : "—"],
            ].map(([label, value]) => (
              <div key={label} className="grid gap-1 rounded-md bg-card p-4 shadow-card">
                <span className="text-xs text-muted-foreground">{label}</span>
                <span className="text-xl tabular-nums">{value}</span>
              </div>
            ))}
          </div>
          {report.rows.length ? (
            <div className="overflow-x-auto rounded-md bg-card shadow-card">
              <table className="w-full text-sm">
                <thead className="text-left text-xs text-muted-foreground">
                  <tr>
                    {[
                      level === "campaign" ? t.campaign : level === "adset" ? t.adset : t.ad,
                      t.status,
                      t.budget,
                      t.spend,
                      t.reach,
                      t.clicks,
                      t.leads,
                      t.costPerLead,
                      t.conversations,
                      t.costPerConversation,
                      t.result,
                    ].map((h) => (
                      <th key={h} className="px-3 py-2 font-medium">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {report.rows.map((c) => (
                    <tr key={c.id} className="border-t border-border">
                      <td className="px-3 py-2">
                        {c.level === "ad" ? (
                          c.name
                        ) : (
                          // a campaign opens its ad sets; an ad set opens its ads
                          <Link
                            className="underline-offset-2 hover:underline"
                            href={c.level === "campaign" ? href(current.id, period, "adset", c.id, null) : href(current.id, period, "ad", c.campaignId, c.id)}
                          >
                            {c.name}
                          </Link>
                        )}
                      </td>
                      <td className="px-3 py-2 text-xs">{c.status ?? "—"}</td>
                      <td className="px-3 py-2">{c.level === "ad" ? "—" : budget(c, report.currency)}</td>
                      <td className="px-3 py-2 tabular-nums">{money(c.spend, report.currency)}</td>
                      <td className="px-3 py-2 tabular-nums">{int(c.reach)}</td>
                      <td className="px-3 py-2 tabular-nums">{int(c.clicks)}</td>
                      <td className="px-3 py-2 tabular-nums">{int(c.leads)}</td>
                      <td className="px-3 py-2 tabular-nums">{c.costPerLead != null ? money(c.costPerLead, report.currency) : "—"}</td>
                      <td className="px-3 py-2 tabular-nums">{int(c.conversations)}</td>
                      <td className="px-3 py-2 tabular-nums">{c.costPerConversation != null ? money(c.costPerConversation, report.currency) : "—"}</td>
                      <td className="px-3 py-2">{resultLabel(c.result)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{level === "campaign" ? t.noCampaigns : t.noRows}</p>
          )}
        </>
      )}
      {current && actions.some((x) => x.status === "pending") && (
        <section className="grid max-w-xl gap-3 rounded-md bg-card p-5 text-sm shadow-card">
          <h2 className="font-semibold">{t.pendingTitle}</h2>
          {actions
            .filter((x) => x.status === "pending")
            .map((x) => {
              const p = (x.payload ?? {}) as { change?: { status?: string; dailyBudget?: number }; dailyTotalBefore?: number; dailyTotalAfter?: number; dailyCap?: number }
              return (
                <form key={x.id} action={decideAdAction} className="grid gap-2 border-t border-border pt-3 first-of-type:border-0 first-of-type:pt-0">
                  <input type="hidden" name="actionId" value={x.id} />
                  <p className="font-medium">
                    {fmt(t.pendingWhat, { kind: x.kind, type: x.targetType ?? "", id: x.targetId ?? "" })}
                    {p.change?.dailyBudget != null ? ` → ${money(p.change.dailyBudget, current.currency)}` : p.change?.status ? ` → ${p.change.status}` : ""}
                  </p>
                  {p.dailyTotalAfter != null && (
                    <p className="text-muted-foreground">
                      {fmt(t.pendingTotals, {
                        before: money(p.dailyTotalBefore ?? 0, current.currency),
                        after: money(p.dailyTotalAfter, current.currency),
                        cap: money(p.dailyCap ?? 0, current.currency),
                      })}
                    </p>
                  )}
                  {x.reason && <p className="text-muted-foreground">{x.reason}</p>}
                  <div className="flex gap-2">
                    <Button size="sm" type="submit" name="decision" value="approve">
                      {t.approve}
                    </Button>
                    <Button size="sm" variant="ghost" type="submit" name="decision" value="reject">
                      {t.reject}
                    </Button>
                  </div>
                </form>
              )
            })}
        </section>
      )}
      {current && policy && (
        <form key={`${current.id}:${policy.updatedAt ?? "default"}`} action={savePolicyAction} className="grid max-w-xl gap-3 rounded-md bg-card p-5 shadow-card">
          <input type="hidden" name="adAccountId" value={current.id} />
          <h2 className="font-semibold">{t.policyTitle}</h2>
          <fieldset className="grid gap-2 text-sm">
            {AUTONOMY.map((a) => (
              <label key={a} className="flex items-start gap-2">
                <input type="radio" name="autonomy" value={a} defaultChecked={policy.autonomy === a} className="mt-1" />
                {t[`autonomy_${a}`]}
              </label>
            ))}
          </fieldset>
          <div className="grid grid-cols-2 gap-3">
            {(
              [
                ["dailyCap", t.dailyCap, policy.dailyCap],
                ["monthlyCap", t.monthlyCap, policy.monthlyCap],
              ] as const
            ).map(([name, label, value]) => (
              <label key={name} className="grid gap-1 text-sm font-medium">
                {fmt(label, { currency: current.currency ?? "" })}
                <input
                  name={name}
                  type="number"
                  min="1"
                  step="0.01"
                  required
                  defaultValue={value}
                  className="h-9 rounded-lg border border-input bg-card px-3 text-sm font-normal tabular-nums"
                />
              </label>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {policy.isDefault ? `${t.policyDefault} ` : ""}
            {t.policyHint}
          </p>
          <div>
            <Button size="sm" type="submit">
              {t.savePolicy}
            </Button>
          </div>
        </form>
      )}
      {current && (
        <section className="grid max-w-xl gap-2 rounded-md bg-card p-5 text-sm shadow-card">
          <h2 className="font-semibold">{t.actionsTitle}</h2>
          {actions.length ? (
            <ul className="grid gap-1">
              {actions.slice(0, 10).map((a) => (
                <li key={a.id} className="flex flex-wrap gap-2">
                  <span className="text-muted-foreground tabular-nums">{dateFmt.format(new Date(a.createdAt))}</span>
                  <span>{a.kind}</span>
                  {a.targetId && <span className="text-muted-foreground">{a.targetId}</span>}
                  <span className="text-xs">{a.status}</span>
                  <span className="text-xs text-muted-foreground">{a.requestedBy}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">{t.actionsEmpty}</p>
          )}
        </section>
      )}
      <p className="text-xs text-muted-foreground">{t.readOnly}</p>
    </div>
  )
}

export default async function AdsPage({ searchParams }: PageProps<"/[lang]/anuncios">) {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader title={t.ads.title} description={t.ads.description} />
      <Suspense fallback={<Skeleton className="h-64 bg-muted" />}>
        <Ads searchParams={searchParams as Promise<Params>} />
      </Suspense>
    </Page>
  )
}
