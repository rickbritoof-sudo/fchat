// Read-only picture of an automation graph: nodes with a position and the connections
// between them (button taps, yes/no of a check, "after N tries"). No React, no server
// imports, so it can be tested alone and reused by the editor later.

import type { Graph, GraphNode } from "@/server/engine/graph"
import { END_NODE } from "@/server/engine/graph"

export const TRIGGER_ID = "__trigger"
export const END_ID = "__end"

export type FlowEdge = {
  id: string
  from: string
  to: string
  /** "yes" / "no" for a check; "tap" for a button; "limit" after max_loops; "next" otherwise. */
  kind: "next" | "yes" | "no" | "tap" | "limit"
  /** Which exit of the source node it leaves from: "next", "yes", "no", "limit" or "btn:<id>" / "q:<id>". */
  handle: string
  /** Text of the tapped button, when the edge comes from one. */
  label?: string
  /** The edge goes back to a node that comes before it (a retry loop). */
  loop: boolean
}

export type FlowNodeView = {
  id: string
  node: GraphNode | null
  kind: "trigger" | "end" | "node"
  x: number
  y: number
}

export type FlowView = { nodes: FlowNodeView[]; edges: FlowEdge[] }

export const COL_W = 340
export const ROW_H = 230

export function rawEdges(g: Graph): Omit<FlowEdge, "loop" | "id">[] {
  const out: Omit<FlowEdge, "loop" | "id">[] = []
  const to = (t: string | undefined) => (t === END_NODE ? END_ID : t)
  for (const n of g.nodes) {
    const add = (target: string | undefined, kind: FlowEdge["kind"], label?: string, handle: string = kind === "tap" ? "next" : kind) => {
      const t = to(target)
      if (t) out.push({ from: n.id, to: t, kind, label, handle })
    }
    if (n.type === "check_follow" || n.type === "condition") {
      add(n.yes, "yes")
      add(n.no, "no")
      continue
    }
    if (n.type === "collect" || n.type === "actions") {
      add(n.next, "next")
      continue
    }
    let taps = 0
    for (const b of n.buttons ?? []) {
      if (b.type === "postback") {
        taps++
        add(b.next, "tap", b.title, `btn:${b.id}`)
      }
    }
    for (const q of n.quick_replies ?? []) {
      taps++
      add(q.next, "tap", q.title, `q:${q.id}`)
    }
    if (n.max_loops) add(n.on_max, "limit")
    if (n.next) add(n.next, "next")
    else if (!taps && !n.max_loops) out.push({ from: n.id, to: END_ID, kind: "next", handle: "next" })
    else if (n.buttons?.some((b) => b.type === "postback" && !b.next)) out.push({ from: n.id, to: END_ID, kind: "next", handle: "next" })
  }
  return out
}

export function layoutGraph(g: Graph): FlowView {
  const raw = rawEdges(g)
  const known = new Set(g.nodes.map((n) => n.id))
  const edgesIn = raw.filter((e) => (known.has(e.from) || e.from === TRIGGER_ID) && (known.has(e.to) || e.to === END_ID))
  edgesIn.unshift({
    from: TRIGGER_ID,
    to: g.start,
    kind: "next",
    handle: "next",
  })

  // depth = shortest distance from the trigger; an edge to a node at the same or a smaller depth is a loop
  const depth = new Map<string, number>([[TRIGGER_ID, 0]])
  const queue = [TRIGGER_ID]
  while (queue.length) {
    const cur = queue.shift()!
    for (const e of edgesIn) {
      if (e.from === cur && !depth.has(e.to)) {
        depth.set(e.to, depth.get(cur)! + 1)
        queue.push(e.to)
      }
    }
  }
  const maxDepth = Math.max(0, ...depth.values())
  // the end goes to the last column
  if (depth.has(END_ID)) depth.set(END_ID, maxDepth + (depth.get(END_ID)! <= maxDepth ? 1 : 0))

  const edges: FlowEdge[] = edgesIn
    .filter((e) => depth.has(e.from) && depth.has(e.to))
    .map((e, i) => ({
      ...e,
      id: `e${i}`,
      loop: depth.get(e.to)! <= depth.get(e.from)!,
    }))

  const rows = new Map<number, number>()
  const place = (id: string, kind: FlowNodeView["kind"], node: GraphNode | null): FlowNodeView | null => {
    const d = depth.get(id)
    if (d === undefined) return null // unreachable from the start: not drawn
    const r = rows.get(d) ?? 0
    rows.set(d, r + 1)
    return { id, node, kind, x: d * COL_W, y: r * ROW_H }
  }
  const nodes: FlowNodeView[] = []
  const t = place(TRIGGER_ID, "trigger", null)
  if (t) nodes.push(t)
  const ordered = [...g.nodes].sort((a, b) => (depth.get(a.id) ?? 99) - (depth.get(b.id) ?? 99))
  for (const n of ordered) {
    const p = place(n.id, "node", n)
    if (p) nodes.push(p)
  }
  const end = depth.has(END_ID) ? place(END_ID, "end", null) : null
  if (end) nodes.push(end)
  return { nodes, edges }
}
