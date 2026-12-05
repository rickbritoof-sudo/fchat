import Link from "next/link"
import { notFound } from "next/navigation"
import { Suspense } from "react"
import { ArrowLeftIcon, PencilIcon, WorkflowIcon } from "lucide-react"
import { buttonVariants } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Page, PageHeader } from "@/components/mc/page-header"
import { Funnel } from "@/components/mc/stats"
import { StatusBadge } from "@/components/mc/status-badge"
import { scopeText } from "@/lib/format"
import { getAutomation, funnel } from "@/server/queries"
import { requireUser } from "@/server/session"
import { getT, pageTitle } from "@/server/i18n"
import { getDb } from "@/server/db"
import { clampHours, flowSteps, stuckPeople } from "@/server/flow-steps"
import { FlowStepsPanel } from "./flow-steps-panel"
import { fmt, quote } from "@/lib/i18n/locale"
import type { Graph, SendMessageNode } from "@/server/engine/graph"
import { FlowCanvas } from "@/components/flow/flow-canvas"
import { layoutGraph } from "@/lib/flow/layout"
import { StatusToggle } from "../status-toggle"
import { DeleteAutomationButton } from "../delete-button"

export const generateMetadata = pageTitle((t) => t.automations.title)

async function Detail({ params, searchParams }: { params: PageProps<"/[lang]/automations/[id]">["params"]; searchParams: PageProps<"/[lang]/automations/[id]">["searchParams"] }) {
  const { id } = await params
  const hours = clampHours((await searchParams).parado)
  const [user, { locale, t: all }] = await Promise.all([requireUser(), getT()])
  const t = all.automations
  const NODE_LABEL: Record<string, string> = { open: t.nodeOpen, ask: t.nodeAsk, link: t.nodeLink }
  const a = await getAutomation(user.id, id)
  if (!a) notFound()
  const f = await funnel(user.id, a.id)
  const graph = a.graph as Graph | null
  const db = await getDb()
  const [steps, stuck] = await Promise.all([flowSteps(db, user.id, a.id, hours), stuckPeople(db, user.id, a.id, { stuckHours: hours, limit: 100 })])
  const stats = Object.fromEntries((steps?.steps ?? []).map((x) => [x.nodeId, { reached: x.reached, stuck: x.stuck }]))
  const messages = (graph?.nodes.filter((n) => n.type === "send_message") ?? []) as SendMessageNode[]
  return (
    <>
      <PageHeader
        title={a.name}
        description={`@${a.username} · ${fmt(t.triggerOn, {
          words: a.keywords?.length ? a.keywords.map((k) => quote(locale, k)).join(", ") : t.anyComment,
          scope: scopeText(a.post_scope, a.media_ids, locale),
        })}`}
        action={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={a.status} locale={locale} />
            <DeleteAutomationButton id={a.id} name={a.name} />
            <Link href={`/automations/${a.id}/edit`} className={buttonVariants({ variant: "outline" })}>
              <PencilIcon aria-hidden /> {all.common.edit}
            </Link>
            <Link href={`/automations/${a.id}/flow`} className={buttonVariants({ variant: "outline" })}>
              <WorkflowIcon aria-hidden /> {all.flow.modeVisual}
            </Link>
            <StatusToggle id={a.id} name={a.name} status={a.status} />
          </div>
        }
      />
      <section aria-labelledby="embudo" className="grid gap-3">
        <h2 id="embudo" className="text-lg">
          {t.last7}
        </h2>
        <Funnel
          steps={[
            { label: t.fCommented, value: f.triggered ?? 0 },
            { label: t.fDm, value: f.dm_sent ?? 0 },
            { label: t.fOpened, value: f.opened ?? 0 },
            { label: t.fFollowed, value: f.followed ?? 0 },
            { label: t.fLink, value: f.link_sent ?? 0 },
          ]}
        />
      </section>
      {graph && (
        <section aria-labelledby="fluxo" className="grid gap-3">
          <div>
            <h2 id="fluxo" className="text-lg">
              {t.flowTitle}
            </h2>
            <p className="text-sm text-muted-foreground">{t.flowHint}</p>
          </div>
          <FlowCanvas
            view={layoutGraph(graph)}
            stats={stats}
            labels={{
              trigger: t.flowTrigger,
              triggerText: fmt(t.triggerOn, {
                words: a.keywords?.length ? a.keywords.map((k) => quote(locale, k)).join(", ") : t.anyComment,
                scope: scopeText(a.post_scope, a.media_ids, locale),
              }),
              end: t.flowEnd,
              followCheck: t.flowFollow,
              collect: t.flowCollect,
              yes: t.flowYes,
              no: t.flowNo,
              limit: t.flowLimit,
              loop: t.flowLoop,
              nodeNames: NODE_LABEL,
              buttonTeam: t.flowTeam,
              fields: { name: t.flowName, phone: t.flowPhone, email: t.flowEmail },
              actions: all.flow.actions,
              actionKinds: { add_tag: all.flow.actionAddTag, remove_tag: all.flow.actionRemoveTag, set_field: all.flow.actionSetField, move_stage: all.flow.actionMoveStage },
              conditionKinds: { has_field: t.condHasField, has_tag: t.condHasTag, origin: t.condOrigin, office_hours: t.condHours },
              channels: {
                instagram_comment: t.chInstagramComment,
                instagram_dm: t.chInstagramDm,
                instagram_story: t.chInstagramStory,
                facebook_comment: t.chFacebookComment,
                facebook_dm: t.chFacebookDm,
                whatsapp: "WhatsApp",
                threads: "Threads",
                manual: t.chManual,
              },
            }}
          />
        </section>
      )}
      {graph && steps && <FlowStepsPanel id={a.id} graph={graph} steps={steps} people={stuck ?? []} labels={t} nodeNames={NODE_LABEL} />}
      <section aria-labelledby="mensajes" className="grid gap-3">
        <h2 id="mensajes" className="text-lg">
          {t.messages}
        </h2>
        <ol className="grid gap-3 md:grid-cols-3">
          {messages.map((m) => (
            <li key={m.id} className="grid content-start gap-2 rounded-md bg-card p-4 shadow-card">
              <span className="text-xs font-medium text-muted-foreground">{NODE_LABEL[m.id] ?? m.id}</span>
              <p className="whitespace-pre-wrap">{m.text}</p>
              {m.buttons?.length ? (
                <ul className="grid gap-1.5">
                  {m.buttons.map((b) => (
                    <li key={b.id} className="rounded-sm bg-muted px-3 py-1.5 text-center text-sm font-medium">
                      {b.title}
                      {b.type === "url" && <span className="block truncate text-xs font-normal text-muted-foreground">{b.url}</span>}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          ))}
        </ol>
      </section>
    </>
  )
}

export default async function AutomationPage({ params, searchParams }: PageProps<"/[lang]/automations/[id]">) {
  const t = (await getT()).t.automations
  return (
    <Page>
      <Link href="/automations" className="inline-flex w-fit items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-4" aria-hidden /> {t.title}
      </Link>
      <Suspense fallback={<Skeleton className="h-96 bg-muted" />}>
        <Detail params={params} searchParams={searchParams} />
      </Suspense>
    </Page>
  )
}
