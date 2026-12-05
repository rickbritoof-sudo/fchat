// Coordinator API: the visual flow of an automation (conditions and branches), see API_COORDENADOR.md.
//
//   GET  /automations/{id}/flow             the graph (draft, else live), what blocks activation
//   POST /automations/{id}/flow             save the graph as a DRAFT (never touches what is live)
//   POST /automations/{id}/flow/activate    make the draft live: needs the owner's yes
//
// Same rules as the dashboard editor: a draft may be half built, going live is validated, and the
// owner confirms. Texts go through the same content guardrails as the wizard's.

import type { Db } from "./db"
import { classifyLesson } from "./ai/guardrails"
import { cleanGraph } from "./engine/clean"
import { validateGraph, hasErrors, type GraphIssue } from "./engine/validate"
import type { Graph } from "./engine/graph"
import { findConflicts } from "./automations"
import { flowTrigger, loadFlow, publishFlow, saveFlowDraft } from "./flow-draft"
import { flowSteps, stuckPeople } from "./flow-steps"
import { audit, fail, isRes, needsOwner, object, type Actor, type Res } from "./coordinator-agents"

const UUID = /^[0-9a-f-]{36}$/i

async function owned(db: Db, userId: string, id: string) {
  if (!UUID.test(id)) return fail(404, "not_found", "automation not found")
  const flow = await loadFlow(db, userId, id, "pt")
  if (!flow) {
    const [other] = await db.query(`select 1 from automations where id = $1`, [id])
    return other ? fail(403, "forbidden", "that automation does not belong to this installation's owner") : fail(404, "not_found", "automation not found")
  }
  return flow
}

const issueView = (i: GraphIssue) => ({ level: i.level, code: i.code, nodeId: i.node ?? null, detail: i.detail ?? null })

/** The texts a person receives cannot promise results, diagnose or tell the AI to ignore its rules. */
function forbidden(g: Graph): Res | null {
  const texts = g.nodes.flatMap((n) =>
    n.type === "send_message" ? [n.text, ...(n.buttons ?? []).map((b) => b.title)] : n.type === "collect" ? [n.text, n.retry_text] : [],
  )
  for (const t of texts) {
    const v = classifyLesson(t ?? "")
    if (v.blocked === "promise" || v.blocked === "diagnosis" || v.blocked === "instruction") {
      return fail(422, "forbidden_content", `a message cannot ${v.blocked === "promise" ? "promise results" : v.blocked === "diagnosis" ? "diagnose" : "carry instructions to the AI"}: «${(t ?? "").slice(0, 80)}»`)
    }
  }
  return null
}

function flowBody(f: NonNullable<Awaited<ReturnType<typeof loadFlow>>>, extra: Record<string, unknown> = {}) {
  const issues = validateGraph(f.graph)
  return {
    ok: true,
    automationId: f.id,
    accountId: f.accountId,
    name: f.name,
    status: f.status,
    mode: f.kind === "flow" ? "visual" : "form",
    hasDraft: f.hasDraft,
    graph: f.graph,
    trigger: { scope: f.trigger.scope, keywords: f.trigger.words, note: "the trigger (word, posts, public replies) is edited with PATCH /automations/{id}" },
    canActivate: !hasErrors(issues),
    issues: issues.map(issueView),
    ...extra,
  }
}

export async function flowReadApi(db: Db, userId: string, id: string): Promise<Res> {
  const f = await owned(db, userId, id)
  if (isRes(f)) return f
  return { status: 200, body: flowBody(f) }
}

export async function flowSaveApi(db: Db, a: Actor, id: string, raw: unknown): Promise<Res> {
  const f = await owned(db, a.userId, id)
  if (isRes(f)) return f
  const b = object(raw)
  if (!b || Object.keys(b).some((k) => k !== "graph")) return fail(422, "validation", "body must be { graph: { start, nodes } }")
  const graph = cleanGraph(b.graph)
  if (!graph) return fail(422, "validation", "graph needs a start and nodes of the types send_message, condition, check_follow, collect, actions")
  const bad = forbidden(graph)
  if (bad) return bad
  const r = await saveFlowDraft(db, a.userId, id, graph)
  if (!r.ok) return fail(r.error === "not_found" ? 404 : 422, r.error, "could not save the draft")
  await audit(db, a, { action: "automation.flow_draft", targetType: "automation", targetId: id, before: { nodes: f.graph.nodes.length, hadDraft: f.hasDraft }, after: { nodes: graph.nodes.length, issues: r.issues.length } })
  const fresh = (await loadFlow(db, a.userId, id, "pt"))!
  // a live automation keeps running what was published; the draft goes live on the next flow/activate
  return { status: 200, body: flowBody(fresh, { pendingChanges: fresh.status === "live" }) }
}

export async function flowActivateApi(db: Db, a: Actor, id: string, raw: unknown): Promise<Res> {
  const f = await owned(db, a.userId, id)
  if (isRes(f)) return f
  const b = object(raw) ?? {}
  if (b.confirmedByOwner !== true) return needsOwner(["activating an automation (it starts sending DMs)"])
  if (!f.hasDraft) return fail(409, "no_draft", "there is no draft to activate; save one with POST /automations/{id}/flow")
  const issues = validateGraph(f.graph)
  if (hasErrors(issues)) {
    return { status: 422, body: { ok: false, error: { code: "incomplete", message: "the flow has problems; see issues" }, issues: issues.filter((i) => i.level === "error").map(issueView) } }
  }
  const trigger = await flowTrigger(db, a.userId, id, "pt")
  const conflicts = trigger ? await findConflicts(db, f.accountId, id, trigger, "pt") : []
  if (conflicts.length && b.acceptConflicts !== true) {
    return {
      status: 422,
      body: { ok: false, error: { code: "conflict", message: "another live automation of this account answers the same comments; show the owner and send acceptConflicts: true if they agree" }, conflicts },
    }
  }
  const r = await publishFlow(db, a.userId, id, "pt")
  if (!r.ok) {
    if (r.error === "invalid") return { status: 422, body: { ok: false, error: { code: "incomplete", message: "the trigger is incomplete; fix it with PATCH /automations/{id}" }, issues: (r.triggerIssues ?? []).map((m) => ({ field: "trigger", message: m })) } }
    return fail(r.error === "not_found" ? 404 : 409, r.error, "could not activate")
  }
  await audit(db, a, { action: "automation.flow_activate", targetType: "automation", targetId: id, before: { status: f.status }, after: { status: "live", conflicts }, confirmed: true })
  const fresh = (await loadFlow(db, a.userId, id, "pt"))!
  return { status: 200, body: flowBody(fresh, { conflicts }) }
}

/**
 * GET /automations/{id}/steps: where people stop. Per step: how many reached it, are waiting, did not
 * answer for `stuckHours` (default 24), ended without finishing. Read only. Counts from the day the
 * history started being kept.
 */
export async function flowStepsReadApi(db: Db, userId: string, id: string, query: URLSearchParams): Promise<Res> {
  const f = await owned(db, userId, id)
  if (isRes(f)) return f
  const s = await flowSteps(db, userId, id, Number(query.get("stuckHours") ?? undefined))
  if (!s) return fail(404, "not_found", "automation not found")
  const first = s.steps.length ? Math.max(...s.steps.map((x) => x.reached)) : 0
  return {
    status: 200,
    body: {
      ok: true,
      automationId: id,
      stuckHours: s.stuckHours,
      runs: s.runs,
      completed: s.done,
      steps: s.steps
        .sort((a, b) => b.reached - a.reached)
        .map((x) => ({ nodeId: x.nodeId, reached: x.reached, waiting: x.waiting, stuck: x.stuck, dropped: x.dropped, reachedPct: first ? Math.round((x.reached / first) * 100) : 0 })),
    },
  }
}

/** GET /automations/{id}/steps/stuck?nodeId=&stuckHours=&limit=: who is waiting longer than `stuckHours`, oldest first. */
export async function flowStuckReadApi(db: Db, userId: string, id: string, query: URLSearchParams): Promise<Res> {
  const f = await owned(db, userId, id)
  if (isRes(f)) return f
  const people = await stuckPeople(db, userId, id, {
    nodeId: query.get("nodeId") || undefined,
    stuckHours: Number(query.get("stuckHours") ?? undefined),
    limit: Number(query.get("limit") ?? 50),
  })
  if (!people) return fail(404, "not_found", "automation not found")
  return { status: 200, body: { ok: true, automationId: id, count: people.length, people } }
}
