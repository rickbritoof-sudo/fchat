import { Suspense } from "react"
import Link from "next/link"
import { BotIcon, ChevronRightIcon, PlugZapIcon, UserRoundIcon } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Banner } from "@/components/mc/feedback"
import { Page, PageHeader } from "@/components/mc/page-header"
import { getDb } from "@/server/db"
import { getT, pageTitle } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { FREE_ROUTER, isFreeModel, listModels } from "@/server/ai/openrouter"
import { listLessons } from "@/server/ai/lessons"
import { getAiSettings, monthSpend } from "@/server/ai/settings"
import { AgentForm, AiToggle, KeyForm, ModelForm, ProviderForm, Spend } from "./forms"
import { AgentProvider } from "./agent-context"
import { AgentAccounts, AgentCards, AgentHeader, AgentTabs, NewAgentButton } from "./agents"
import { listAccounts, listAgents, MAX_AGENTS } from "@/server/ai/agents"
import { fmt } from "@/lib/i18n/locale"
import { Lessons } from "./lessons"
import { Simulator } from "./simulator"
import { Triggers } from "./triggers"
import { Skills } from "./skills"
import { listSkillsListed, listVersions, SKILL_LIBRARY } from "@/server/ai/skills-admin"
import { BehaviorForm } from "./behavior"
import { userTimezone } from "@/server/ai/dm"
import { aiActiveNow } from "@/server/ai/schedule"
import { listTriggers } from "@/server/ai/triggers"

export const generateMetadata = pageTitle((t) => t.ai.title)

const usd = (n: number) => (n < 0.01 ? n.toFixed(3) : n.toFixed(2))

async function Content({ searchParams }: { searchParams: PageProps<"/[lang]/atendente">["searchParams"] }) {
  const [user, { t }, sp] = await Promise.all([requireUser(), getT(), searchParams])
  const a = t.ai
  const db = await getDb()
  const [agents, accounts] = await Promise.all([listAgents(db, user.id), listAccounts(db, user.id)])
  const wanted = typeof sp.agente === "string" ? sp.agente : ""
  const agent = agents.find((x) => x.id === wanted) ?? agents[0]
  const [s, spent, models, lessons, triggers, timeZone] = await Promise.all([
    getAiSettings(db, user.id, agent.id),
    monthSpend(db, user.id),
    listModels(),
    listLessons(db, user.id, { agentId: agent.id }),
    listTriggers(db, user.id, agent.id),
    userTimezone(db, user.id),
  ])
  const skillRows = await listSkillsListed(db, agent.id)
  const skills = await Promise.all(
    skillRows.map(async (k) => ({ ...k, history: (await listVersions(db, agent.id, k.id)).map((v) => ({ version: v.version, description: v.description, body: v.body, at: v.createdAt.toISOString() })) })),
  )
  const activeNow = aiActiveNow(s.schedule, new Date(), timeZone)
  const hasInstagram = agent.accounts.some((acc) => acc.platform === "instagram")
  const withoutAgent = accounts.filter((acc) => !acc.agentId).length
  const freeModels = [FREE_ROUTER, ...models.filter((m) => m.id !== FREE_ROUTER && isFreeModel(m.id)).map((m) => m.id)].slice(0, 6)
  const budgetReached = s.monthlyBudgetUsd > 0 && spent >= s.monthlyBudgetUsd
  const canEnable = s.hasKey && !!s.model
  const names = agents.map((x) => ({ id: x.id, name: x.name }))
  const rules = [a.ruleAsked, a.ruleUrgent, a.ruleComplaint, a.ruleDiscount, a.ruleUnknown, a.ruleTooMany, a.ruleHuman, ...(s.whatsappNumber ? [a.ruleWhatsapp] : [])]
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[17rem_minmax(0,1fr)] lg:gap-8">
      <aside aria-labelledby="ai-agents" className="grid gap-3 lg:sticky lg:top-24">
        <div className="flex items-center justify-between gap-2">
          <h2 id="ai-agents" className="text-lg">
            {a.agentsTitle}
          </h2>
          <NewAgentButton agents={names} max={MAX_AGENTS} />
        </div>
        <p className="text-xs text-muted-foreground">{a.agentsText}</p>
        <AgentCards agents={agents} current={agent.id} />
        {withoutAgent > 0 && <Banner tone="warning" title={fmt(a.accountsWithoutAgent, { n: withoutAgent })} />}
      </aside>

      <div className="grid min-w-0 gap-8">
        <AgentProvider id={agent.id}>
          <section key={agent.id} aria-label={agent.name} className="grid min-w-0 gap-4">
            <AgentHeader id={agent.id} name={agent.name} canDelete={agents.length > 1} />
            <AgentTabs
              panels={{
                overview: (
                  <>
                    <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
                      <div className="flex flex-wrap items-center gap-3">
                        <span className={s.enabled ? "rounded-full bg-success-subtle p-2 text-success" : "rounded-full bg-muted p-2 text-muted-foreground"}>
                          <BotIcon className="size-5" aria-hidden />
                        </span>
                        <div className="grid flex-1 gap-0.5">
                          <h3 className="font-medium">{s.enabled ? a.statusOn : a.statusOff}</h3>
                          <p className="text-sm text-muted-foreground">{s.enabled ? a.statusOnText : a.statusOffText}</p>
                        </div>
                      </div>
                      <AiToggle enabled={s.enabled} canEnable={canEnable} />
                      {!s.hasKey && <Banner tone="info" title={a.needKey} />}
                      {s.hasKey && !s.model && <Banner tone="info" title={a.needModel} />}
                      {!agent.accounts.length && <Banner tone="warning" title={a.agentNeedAccount} />}
                      {!s.knowledge.trim() && <Banner tone="warning" title={a.needKnowledge} />}
                      {budgetReached && <Banner tone="warning" title={a.budgetReached} />}
                      {s.enabled && s.schedule.mode !== "always" && (
                        <p className="text-sm text-muted-foreground">{fmt(a.scheduleNow, { state: activeNow ? a.scheduleActive : a.scheduleIdle })}</p>
                      )}
                    </div>
                    <section aria-labelledby="ai-accounts" className="grid gap-3">
                      <div className="grid gap-1">
                        <h3 id="ai-accounts" className="text-base font-medium">
                          {a.agentAccountsTitle}
                        </h3>
                        <p className="text-sm text-muted-foreground">{a.agentAccountsText}</p>
                      </div>
                      <AgentAccounts agentId={agent.id} accounts={accounts} agents={names} />
                    </section>
                    <section aria-labelledby="ai-rules" className="grid gap-3">
                      <div className="grid gap-1">
                        <h3 id="ai-rules" className="text-base font-medium">
                          {a.rulesTitle}
                        </h3>
                        <p className="text-sm text-muted-foreground">{a.rulesText}</p>
                      </div>
                      <ul className="grid gap-2 rounded-md bg-card p-4 text-sm shadow-card sm:p-5">
                        {rules.map((r) => (
                          <li key={r} className="flex items-start gap-2">
                            <UserRoundIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                            {r}
                          </li>
                        ))}
                      </ul>
                    </section>
                  </>
                ),
                knowledge: (
                  <AgentForm
                    values={{
                      businessName: s.businessName,
                      assistantName: s.assistantName,
                      knowledge: s.knowledge,
                      tone: s.tone,
                      handoffMessage: s.handoffMessage,
                      maxReplies: s.maxReplies,
                      fillContacts: s.fillContacts,
                      whatsappNumber: s.whatsappNumber,
                      whatsappButton: s.whatsappButton,
                      whatsappMessage: s.whatsappMessage,
                    }}
                    hasInstagram={hasInstagram}
                  />
                ),
                behavior: (
                  <BehaviorForm
                    timeZone={timeZone}
                    values={{
                      followupEnabled: s.followupEnabled,
                      followupHours: s.followupHours,
                      followupMax: s.followupMax,
                      followupInstruction: s.followupInstruction,
                      audioMode: s.audioMode,
                      schedule: s.schedule,
                      learningMode: s.learningMode,
                    }}
                  />
                ),
                simulator: (
                  <>
                    <p className="text-sm text-muted-foreground">{a.simText}</p>
                    <Simulator />
                  </>
                ),
                triggers: <Triggers triggers={triggers} answerAll={s.answerAll} answerComments={s.answerComments} aiOn={s.enabled} />,
                skills: <Skills skills={skills} library={SKILL_LIBRARY.map((l) => ({ name: l.name, description: l.description, version: l.version, updatedAt: l.updatedAt }))} />,
                lessons: (
                  <Lessons lessons={lessons.map((l) => ({ id: l.id, kind: l.kind, question: l.question, answer: l.answer, enabled: l.enabled, source: l.source, risk: l.risk, autoActivated: l.autoActivated, reason: l.reason }))} />
                ),
              }}
            />
          </section>
        </AgentProvider>

        <details className="group rounded-md border border-border bg-card/60 open:bg-transparent" open={!s.hasKey || undefined}>
          <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 p-4 sm:px-5 [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon className="size-4 text-muted-foreground transition-transform group-open:rotate-90" aria-hidden />
            <span className="font-medium">{a.sharedOpen}</span>
            <span className="text-xs text-muted-foreground">
              {s.model || a.needModel} · <Spend spent={spent} budget={s.monthlyBudgetUsd} />
            </span>
          </summary>
          <div className="grid gap-6 px-4 pb-4 sm:px-5 sm:pb-5">
            <p className="text-sm text-muted-foreground">{a.sharedText}</p>
            <section aria-labelledby="ai-provider" className="grid gap-3">
              <h3 id="ai-provider" className="text-base font-medium">
                {a.providerTitle}
              </h3>
              <ProviderForm provider={s.provider} />
            </section>
            <section aria-labelledby="ai-key" className="grid gap-3">
              <h3 id="ai-key" className="text-base font-medium">
                {s.provider === "meta" ? a.metaKeyTitle : a.keyTitle}
              </h3>
              <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
                {s.provider === "meta" ? (
                  <p className="text-sm text-muted-foreground">
                    {a.metaKeyText}{" "}
                    <a href="https://dev.meta.ai" target="_blank" rel="noreferrer" className="text-link underline-offset-4 hover:underline">
                      dev.meta.ai
                    </a>
                  </p>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {a.keyText}{" "}
                    <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer" className="text-link underline-offset-4 hover:underline">
                      openrouter.ai/keys
                    </a>
                  </p>
                )}
                {s.keyFromEnv ? (
                  <Banner tone="info" title={s.provider === "meta" ? a.metaKeyFromEnv : a.keyFromEnv} />
                ) : (
                  <KeyForm key={s.provider} hasKey={s.hasKey} provider={s.provider} />
                )}
              </div>
            </section>
            <section aria-labelledby="ai-model" className="grid gap-3">
              <h3 id="ai-model" className="text-base font-medium">
                {a.sharedTitle}
              </h3>
              <ModelForm
                values={{ provider: s.provider, model: s.openrouterModel, metaModel: s.metaModel, fallbackModel: s.fallbackModel, monthlyBudgetUsd: s.monthlyBudgetUsd, privacyStrict: s.privacyStrict }}
                freeModels={freeModels}
                models={models.map((m) => ({ id: m.id, label: `${m.name} · US$ ${usd(m.promptPerM)} / ${usd(m.completionPerM)}` }))}
              />
            </section>
          </div>
        </details>
      </div>
    </div>
  )
}

export default async function AssistantPage({ searchParams }: PageProps<"/[lang]/atendente">) {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader
        title={t.ai.title}
        description={t.ai.description}
        action={
          <Link href="/atendente/coordenador" className={buttonVariants({ variant: "outline" })}>
            <PlugZapIcon aria-hidden /> {t.ai.coordTitle}
          </Link>
        }
      />
      <Suspense fallback={<Skeleton className="h-96 bg-muted" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </Page>
  )
}
