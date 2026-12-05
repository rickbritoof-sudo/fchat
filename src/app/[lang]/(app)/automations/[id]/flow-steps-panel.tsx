import Link from "next/link"
import { buttonVariants } from "@/components/ui/button"
import type { Graph } from "@/server/engine/graph"
import { layoutGraph } from "@/lib/flow/layout"
import type { FlowSteps, StuckPerson } from "@/server/flow-steps"
import { fmt } from "@/lib/i18n/locale"

type L = Record<string, string>

/** Where people stop: one row per step with how many reached it, are waiting, did not answer. */
export function FlowStepsPanel({
  id,
  graph,
  steps,
  people,
  labels: t,
  nodeNames,
}: {
  id: string
  graph: Graph
  steps: FlowSteps
  people: StuckPerson[]
  labels: L
  nodeNames: L
}) {
  const order = layoutGraph(graph)
    .nodes.filter((n) => n.kind === "node")
    .sort((a, b) => a.x - b.x || a.y - b.y)
  const stat = new Map(steps.steps.map((s) => [s.nodeId, s]))
  const max = Math.max(1, ...steps.steps.map((s) => s.reached))
  const name = (nodeId: string) => nodeNames[nodeId] ?? nodeId
  return (
    <section aria-labelledby="etapas" className="grid gap-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="etapas" className="text-lg">
            {t.stepsTitle}
          </h2>
          <p className="text-sm text-muted-foreground">{t.stepsHint}</p>
        </div>
        <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
          {t.stepsStuckAfter}
          {[6, 24, 72].map((h) => (
            <Link
              key={h}
              href={`/automations/${id}?parado=${h}`}
              className={buttonVariants({ variant: h === steps.stuckHours ? "default" : "outline", size: "sm" })}
            >
              {h}
              {t.stepsHourUnit}
            </Link>
          ))}
        </div>
      </div>
      {!steps.steps.length ? (
        <p className="rounded-2xl bg-card p-4 text-sm text-muted-foreground shadow-card">{t.stepsNone}</p>
      ) : (
        <ol className="grid gap-2 rounded-2xl bg-card p-4 shadow-card">
          {order.map((n) => {
            const s = stat.get(n.id)
            const reached = s?.reached ?? 0
            return (
              <li key={n.id} className="grid gap-1.5">
                <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm">
                  <span className="font-medium">{name(n.id)}</span>
                  <span className="text-muted-foreground">
                    {t.stepsReached} <b className="text-foreground">{reached}</b> · {t.stepsWaiting} <b className="text-foreground">{s?.waiting ?? 0}</b> ·{" "}
                    {t.stepsStuck} <b className="text-foreground">{s?.stuck ?? 0}</b> · {t.stepsDropped} <b className="text-foreground">{s?.dropped ?? 0}</b>
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
                  <div className="h-full rounded-full bg-primary" style={{ width: `${(reached / max) * 100}%` }} />
                </div>
              </li>
            )
          })}
          <li className="text-sm text-muted-foreground">
            {t.stepsDone}: <b className="text-foreground">{steps.done}</b>
          </li>
        </ol>
      )}
      {people.length > 0 && (
        <div className="grid gap-2">
          <h3 className="text-sm font-medium">
            {t.stepsPeople} ({t.stepsStuckAfter} {steps.stuckHours}
            {t.stepsHourUnit})
          </h3>
          <ul className="grid gap-1.5 rounded-2xl bg-card p-2 shadow-card">
            {people.map((p) => (
              <li key={p.contactId} className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3 py-1.5 text-sm hover:bg-muted">
                <span>
                  <b className="font-medium">{p.name ?? (p.username ? `@${p.username}` : "—")}</b>{" "}
                  <span className="text-muted-foreground">
                    · {name(p.nodeId)} · {fmt(t.stepsAgo, { n: String(p.hours) })}
                  </span>
                </span>
                <Link href={`/inbox?c=${p.contactId}`} className="text-xs font-medium text-primary hover:underline">
                  {t.stepsOpenInbox}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  )
}
