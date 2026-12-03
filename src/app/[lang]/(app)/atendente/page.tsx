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
import { AiToggle, KeyForm, SettingsForm, Spend } from "./forms"
import { Lessons } from "./lessons"
import { Simulator } from "./simulator"
import { Triggers } from "./triggers"
import { listTriggers } from "@/server/ai/triggers"

export const generateMetadata = pageTitle((t) => t.ai.title)

const usd = (n: number) => (n < 0.01 ? n.toFixed(3) : n.toFixed(2))

async function Content() {
  const [user, { t }] = await Promise.all([requireUser(), getT()])
  const a = t.ai
  const db = await getDb()
  const [s, spent, models, lessons, ig, triggers] = await Promise.all([
    getAiSettings(db, user.id),
    monthSpend(db, user.id),
    listModels(),
    listLessons(db, user.id),
    db.query(`select 1 from ig_accounts where user_id = $1 and platform = 'instagram' and status = 'ok' limit 1`, [user.id]),
    listTriggers(db, user.id),
  ])
  const freeModels = [FREE_ROUTER, ...models.filter((m) => m.id !== FREE_ROUTER && isFreeModel(m.id)).map((m) => m.id)].slice(0, 6)
  const budgetReached = s.monthlyBudgetUsd > 0 && spent >= s.monthlyBudgetUsd
  const canEnable = s.hasKey && !!s.model
  return (
    <>
      <section aria-labelledby="ai-status" className="grid gap-3 rounded-md bg-card p-4 shadow-card sm:p-5 md:max-w-3xl">
        <div className="flex flex-wrap items-center gap-3">
          <span className={s.enabled ? "rounded-full bg-success-subtle p-2 text-success" : "rounded-full bg-muted p-2 text-muted-foreground"}>
            <BotIcon className="size-5" aria-hidden />
          </span>
          <div className="grid flex-1 gap-0.5">
            <h2 id="ai-status" className="font-medium">
              {s.enabled ? a.statusOn : a.statusOff}
            </h2>
            <p className="text-sm text-muted-foreground">{s.enabled ? a.statusOnText : a.statusOffText}</p>
          </div>
        </div>
        <AiToggle enabled={s.enabled} canEnable={canEnable} />
        <p className="text-xs text-muted-foreground">
          <Spend spent={spent} budget={s.monthlyBudgetUsd} />
        </p>
        {!s.hasKey && <Banner tone="info" title={a.needKey} />}
        {s.hasKey && !s.model && <Banner tone="info" title={a.needModel} />}
        {!s.knowledge.trim() && <Banner tone="warning" title={a.needKnowledge} />}
        {budgetReached && <Banner tone="warning" title={a.budgetReached} />}
      </section>

      <section aria-labelledby="ai-key" className="grid gap-3 md:max-w-3xl">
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

      <section aria-labelledby="ai-sim" className="grid gap-3 md:max-w-3xl">
        <div className="grid gap-1">
          <h2 id="ai-sim" className="text-lg">
            {a.simTitle}
          </h2>
          <p className="text-sm text-muted-foreground">{a.simText}</p>
        </div>
        <Simulator />
      </section>

      <section id="gatilhos" aria-labelledby="ai-triggers" className="grid scroll-mt-20 gap-3 md:max-w-3xl">
        <h2 id="ai-triggers" className="text-lg">
          {a.trigTitle}
        </h2>
        <Triggers triggers={triggers} answerAll={s.answerAll} aiOn={s.enabled} />
      </section>

      <section aria-labelledby="ai-lessons" className="grid gap-3 md:max-w-3xl">
        <h2 id="ai-lessons" className="text-lg">
          {a.lessonsTitle}
        </h2>
        <Lessons lessons={lessons.map((l) => ({ id: l.id, kind: l.kind, question: l.question, answer: l.answer, enabled: l.enabled, source: l.source }))} />
      </section>

      <section aria-labelledby="ai-settings" className="grid gap-3 md:max-w-3xl">
        <h2 id="ai-settings" className="text-lg">
          {a.settingsTitle}
        </h2>
        <SettingsForm
          values={{
            businessName: s.businessName,
            assistantName: s.assistantName,
            model: s.model,
            fallbackModel: s.fallbackModel,
            knowledge: s.knowledge,
            tone: s.tone,
            handoffMessage: s.handoffMessage,
            monthlyBudgetUsd: s.monthlyBudgetUsd,
            maxReplies: s.maxReplies,
            privacyStrict: s.privacyStrict,
            fillContacts: s.fillContacts,
            whatsappNumber: s.whatsappNumber,
            whatsappButton: s.whatsappButton,
            whatsappMessage: s.whatsappMessage,
          }}
          freeModels={freeModels}
          hasInstagram={ig.length > 0}
          models={models.map((m) => ({ id: m.id, label: `${m.name} · US$ ${usd(m.promptPerM)} / ${usd(m.completionPerM)}` }))}
        />
      </section>

      <section aria-labelledby="ai-rules" className="grid gap-3 md:max-w-3xl">
        <h2 id="ai-rules" className="text-lg">
          {a.rulesTitle}
        </h2>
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
    </>
  )
}

export default async function AssistantPage() {
  const { t } = await getT()
  return (
    <Page>
      <PageHeader title={t.ai.title} description={t.ai.description} />
      <Suspense fallback={<Skeleton className="h-96 bg-muted md:max-w-3xl" />}>
        <Content />
      </Suspense>
    </Page>
  )
}
