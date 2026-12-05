// Checks a graph before it can go live. The visual editor and the Coordinator API both
// save drafts freely, and this runs when someone asks to turn the automation on.
// Pure: no database, no React.

import { LIMITS, isValidUrl } from "@/lib/message"
import { ACTION_KINDS, CONDITION_KINDS, END_NODE, MAX_ACTIONS, ORIGIN_CHANNELS, type Condition, type FlowAction, type Graph } from "./graph"

export type GraphIssue = {
  code: "no_start" | "empty" | "duplicate_id" | "missing_target" | "loop_without_wait" | "bad_condition" | "bad_action" | "unreachable" | "empty_text" | "bad_button"
  node?: string
  /** unreachable is only a warning: the node is never used but does no harm */
  level: "error" | "warning"
  detail?: string
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

export function conditionProblem(c: Condition): string | null {
  if (!c || !CONDITION_KINDS.includes(c.kind)) return "kind"
  if (c.kind === "has_field") return ["name", "phone", "email"].includes(c.field) ? null : "field"
  if (c.kind === "has_tag") return c.tag?.trim() ? null : "tag"
  if (c.kind === "origin") return c.channels?.length && c.channels.every((x) => (ORIGIN_CHANNELS as readonly string[]).includes(x)) ? null : "channels"
  if (c.kind === "office_hours") {
    if (!c.days?.length || !c.days.every((d) => Number.isInteger(d) && d >= 0 && d <= 6)) return "days"
    return HHMM.test(c.start) && HHMM.test(c.end) ? null : "time"
  }
  return "kind"
}

export function actionProblem(a: FlowAction): string | null {
  if (!a || !ACTION_KINDS.includes(a.kind)) return "kind"
  if (a.kind === "add_tag" || a.kind === "remove_tag") return a.tag?.trim() ? null : "tag"
  if (a.kind === "set_field") return a.field?.trim() && a.value?.trim() ? null : "field"
  return a.stage?.trim() ? null : "stage"
}

/** Where each node can go next, ids as written (END_NODE included). */
export function targetsOf(n: Graph["nodes"][number]): string[] {
  if (n.type === "check_follow" || n.type === "condition") return [n.yes, n.no]
  if (n.type === "collect" || n.type === "actions") return [n.next]
  const out: (string | undefined)[] = [n.next, n.on_max]
  for (const b of n.buttons ?? []) if (b.type === "postback") out.push(b.next)
  for (const q of n.quick_replies ?? []) out.push(q.next)
  return out.filter((x): x is string => !!x)
}

export function validateGraph(g: Graph): GraphIssue[] {
  const issues: GraphIssue[] = []
  if (!g.nodes?.length) return [{ code: "empty", level: "error" }]
  const ids = new Set<string>()
  for (const n of g.nodes) {
    if (ids.has(n.id)) issues.push({ code: "duplicate_id", node: n.id, level: "error" })
    ids.add(n.id)
  }
  if (!ids.has(g.start)) issues.push({ code: "no_start", level: "error" })
  for (const n of g.nodes) {
    for (const t of targetsOf(n))
      if (t !== END_NODE && !ids.has(t))
        issues.push({
          code: "missing_target",
          node: n.id,
          level: "error",
          detail: t,
        })
    if (n.type === "condition") {
      const p = conditionProblem(n.condition)
      if (p)
        issues.push({
          code: "bad_condition",
          node: n.id,
          level: "error",
          detail: p,
        })
    }
    if (n.type === "actions") {
      const p = !n.items?.length || n.items.length > MAX_ACTIONS ? "count" : n.items.map(actionProblem).find(Boolean)
      if (p) issues.push({ code: "bad_action", node: n.id, level: "error", detail: p })
    }
    if (n.type === "send_message") {
      for (const b of n.buttons ?? []) {
        if (!b.title.trim())
          issues.push({
            code: "bad_button",
            node: n.id,
            level: "error",
            detail: "title",
          })
        else if (b.type === "url" && !isValidUrl(b.url))
          issues.push({
            code: "bad_button",
            node: n.id,
            level: "error",
            detail: "url",
          })
      }
      if ((n.buttons?.length ?? 0) > LIMITS.buttons)
        issues.push({
          code: "bad_button",
          node: n.id,
          level: "error",
          detail: "count",
        })
    }
    if ((n.type === "send_message" || n.type === "collect") && !n.text.trim()) issues.push({ code: "empty_text", node: n.id, level: "error" })
  }

  // a cycle made only of nodes that never wait (checks and conditions) would spin forever
  const byId = new Map(g.nodes.map((n) => [n.id, n]))
  const instant = (id: string) => {
    const n = byId.get(id)
    return n?.type === "check_follow" || n?.type === "condition" || n?.type === "actions"
  }
  const state = new Map<string, 1 | 2>()
  const visit = (id: string): boolean => {
    if (state.get(id) === 2) return false
    if (state.get(id) === 1) return true
    state.set(id, 1)
    const n = byId.get(id)
    const found = !!n && instant(id) && targetsOf(n).some((t) => instant(t) && visit(t))
    state.set(id, 2)
    return found
  }
  for (const n of g.nodes)
    if (instant(n.id) && visit(n.id)) {
      issues.push({ code: "loop_without_wait", node: n.id, level: "error" })
      break
    }

  const seen = new Set<string>()
  const walk = (id: string) => {
    if (seen.has(id) || !byId.has(id)) return
    seen.add(id)
    targetsOf(byId.get(id)!).forEach(walk)
  }
  walk(g.start)
  for (const n of g.nodes) if (!seen.has(n.id)) issues.push({ code: "unreachable", node: n.id, level: "warning" })
  return issues
}

export const hasErrors = (issues: GraphIssue[]) => issues.some((i) => i.level === "error")
