import { Suspense } from "react"
import { BotIcon, UserRoundIcon } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { Banner } from "@/components/mc/feedback"
import { Page, PageHeader } from "@/components/mc/page-header"
import { getDb } from "@/server/db"
import { getT, pageTitle } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { FREE_ROUTER, isFreeModel, listModels } from "@/server/ai/openrouter"
import { listLessons } from "@/server/ai/lessons"
import { getAiSettings, monthSpend } from "@/server/ai/settings"
import { AgentForm, AiToggle, KeyForm, ModelForm, Spend } from "./forms"
import { AgentProvider } from "./agent-context"
import { AgentAccounts, AgentCards, AgentHeader, NewAgentButton } from "./agents"
import { listAccounts, listAgents, MAX_AGENTS } from "@/server/ai/agents"
import { fmt } from "@/lib/i18n/locale"
import { Lessons } from "./lessons"
import { Simulator } from "./simulator"
import { Triggers } from "./triggers"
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
  const [s, spent, models, lessons, triggers] = await Promise.all([
    getAiSettings(db, user.id, agent.id),
    monthSpend(db, user.id),
    listModels(),
    listLessons(db, user.id, { agentId: agent.id }),
    listTriggers(db, user.id, agent.id),
  ])
  const hasInstagram = agent.accounts.some((acc) => acc.platform === "instagram")
  const withoutAgent = accounts.filter((acc) => !acc.agentId).length
  const freeModels = [FREE_ROUTER, ...models.filter((m) => m.id !== FREE_ROUTER && isFreeModel(m.id)).map((m) => m.id)].slice(0, 6)
  const budgetReached = s.monthlyBudgetUsd > 0 && spent >= s.monthlyBudgetUsd
  const canEnable = s.hasKey && !!s.model
  const names = agents.map((x) => ({ id: x.id, name: x.name }))
  return (
    <>
      <section aria-labelledby="ai-agents" className="grid gap-3 md:max-w-3xl">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div className="grid gap-1">
            <h2 id="ai-agents" className="text-lg">
              {a.agentsTitle}
            </h2>
            <p className="text-sm text-muted-foreground">{a.agentsText}</p>
          </div>
          <NewAgentButton agents={names} max={MAX_AGENTS} />
        </div>
        <AgentCards agents={agents} current={agent.id} />
        {withoutAgent > 0 && <Banner tone="warning" title={fmt(a.accountsWithoutAgent, { n: withoutAgent })} />}
      </section>

      <AgentProvider id={agent.id}>
        <div key={agent.id} className="grid gap-8 border-t pt-6 md:max-w-3xl">
          <AgentHeader id={agent.id} name={agent.name} canDelete={agents.length > 1} />

          <section aria-labelledby="ai-status" className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
            <div className="flex flex-wrap items-center gap-3">
              <span className={s.enabled ? "rounded-full bg-success-subtle p-2 text-success" : "rounded-full bg-muted p-2 text-muted-foreground"}>
                <BotIcon className="size-5" aria-hidden />
              </span>
              <div className="grid flex-1 gap-0.5">
                <h3 id="ai-status" className="font-medium">
                  {s.enabled ? a.statusOn : a.statusOff}
                </h3>
                <p className="text-sm text-muted-foreground">{s.enabled ? a.statusOnText : a.statusOffText}</p>
              </div>
            </div>
            <AiToggle enabled={s.enabled} canEnable={canEnable} />
            {!s.hasKey && <Banner tone="info" title={a.needKey} />}
            {s.hasKey && !s.model && <Banner tone="info" title={a.needModel} />}
            {!agent.accounts.length && <Banner tone="warning" title={a.agentNeedAccount} />}
            {!s.knowledge.trim() && <Banner tone="warning" title={a.needKnowledge} />}
            {budgetReached && <Banner tone="warning" title={a.budgetReached} />}
          </section>

          <section aria-labelledby="ai-accounts" className="grid gap-3">
            <div className="grid gap-1">
              <h3 id="ai-accounts" className="text-lg">
                {a.agentAccountsTitle}
              </h3>
              <p className="text-sm text-muted-foreground">{a.agentAccountsText}</p>
            </div>
            <AgentAccounts agentId={agent.id} accounts={accounts} agents={names} />
          </section>

          <section aria-labelledby="ai-sim" className="grid gap-3">
            <div className="grid gap-1">
              <h3 id="ai-sim" className="text-lg">
                {a.simTitle}
              </h3>
              <p className="text-sm text-muted-foreground">{a.simText}</p>
            </div>
            <Simulator />
          </section>

          <section id="gatilhos" aria-labelledby="ai-triggers" className="grid scroll-mt-20 gap-3">
            <h3 id="ai-triggers" className="text-lg">
              {a.trigTitle}
            </h3>
            <Triggers triggers={triggers} answerAll={s.answerAll} aiOn={s.enabled} />
          </section>

          <section aria-labelledby="ai-lessons" className="grid gap-3">
            <h3 id="ai-lessons" className="text-lg">
              {a.lessonsTitle}
            </h3>
            <Lessons lessons={lessons.map((l) => ({ id: l.id, kind: l.kind, question: l.question, answer: l.answer, enabled: l.enabled, source: l.source }))} />
          </section>

          <section aria-labelledby="ai-settings" className="grid gap-3">
            <h3 id="ai-settings" className="text-lg">
              {a.settingsTitle}
            </h3>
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
          </section>

          <section aria-labelledby="ai-rules" className="grid gap-3">
            <h3 id="ai-rules" className="text-lg">
              {a.rulesTitle}
            </h3>
            <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
              <p className="text-sm text-muted-foreground">{a.rulesText}</p>
              <ul className="grid gap-2 text-sm">
                {[a.ruleAsked, a.ruleUrgent, a.ruleComplaint, a.ruleDiscount, a.ruleUnknown, a.ruleTooMany, a.ruleHuman, ...(s.whatsappNumber ? [a.ruleWhatsapp] : [])].map((r) => (
                  <li key={r} className="flex items-start gap-2">
                    <UserRoundIcon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />
                    {r}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        </div>
      </AgentProvider>

      <div className="grid gap-8 border-t pt-6 md:max-w-3xl">
        <section aria-labelledby="ai-key" className="grid gap-3">
          <h2 id="ai-key" className="text-lg">
            {a.keyTitle}
          </h2>
          <div className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5">
            <p className="text-sm text-muted-foreground">
              {a.keyText}{" "}
              <a href="https://openrouter.ai/keys" target="_blank" rel="noreferrer" className="text-link underline-offset-4 hover:underline">
                openrouter.ai/keys
              </a>
            </p>
            {s.keyFromEnv ? <Banner tone="info" title={a.keyFromEnv} /> : <KeyForm hasKey={s.hasKey} />}
          </div>
        </section>

        <section aria-labelledby="ai-model" className="grid gap-3">
          <div className="grid gap-1">
            <h2 id="ai-model" className="text-lg">
              {a.sharedTitle}
            </h2>
            <p className="text-sm text-muted-foreground">
              {a.sharedText} <Spend spent={spent} budget={s.monthlyBudgetUsd} />
            </p>
          </div>
          <ModelForm
            values={{ model: s.model, fallbackModel: s.fallbackModel, monthlyBudgetUsd: s.monthlyBudgetUsd, privacyStrict: s.privacyStrict }}
            freeModels={freeModels}
            models={models.map((m) => ({ id: m.id, label: `${m.name} · US$ ${usd(m.promptPerM)} / ${usd(m.completionPerM)}` }))}
          />
        </section>
      </div>
    </>
  )
}

export default async function AssistantPage({ searchParams }: PageProps<"/[lang]/atendente">) {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader title={t.ai.title} description={t.ai.description} />
      <Suspense fallback={<Skeleton className="h-96 bg-muted md:max-w-3xl" />}>
        <Content searchParams={searchParams} />
      </Suspense>
    </Page>
  )
}
