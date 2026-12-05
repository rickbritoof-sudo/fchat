// Pure changes to a graph, for the visual editor. Every function returns a new graph and
// never touches the argument. No React, no database: the screen only calls these.

import { END_NODE, type Condition, type Graph, type GraphButton, type GraphNode, type SendMessageNode } from "@/server/engine/graph"
import { MAX_NODES } from "@/server/engine/clean"
import { END_ID, TRIGGER_ID } from "./layout"

export type NewKind = "send_message" | "condition" | "check_follow" | "collect" | "actions"

/** Every exit of a node: where it is drawn from and where it points (null = not connected). */
export type Exit = { handle: string; label?: string; to: string | null }

export function exitsOf(n: GraphNode): Exit[] {
  if (n.type === "check_follow" || n.type === "condition")
    return [
      { handle: "yes", to: n.yes || null },
      { handle: "no", to: n.no || null },
    ]
  if (n.type === "collect" || n.type === "actions") return [{ handle: "next", to: n.next || null }]
  const out: Exit[] = []
  for (const b of n.buttons ?? []) if (b.type === "postback") out.push({ handle: `btn:${b.id}`, label: b.title, to: b.next ?? null })
  for (const q of n.quick_replies ?? []) out.push({ handle: `q:${q.id}`, label: q.title, to: q.next ?? null })
  // a message that waits for a tap goes on through the buttons; "next" only exists without them
  if (!out.length) out.push({ handle: "next", to: n.next ?? null })
  if (n.max_loops) out.push({ handle: "limit", to: n.on_max ?? null })
  return out
}

export type EditorEdge = {
  id: string
  from: string
  handle: string
  to: string
  label?: string
}

/** The drawn connections. "end" is the virtual End node; the trigger points at the start. */
export function editorEdges(g: Graph): EditorEdge[] {
  const out: EditorEdge[] = [
    {
      id: `${TRIGGER_ID}>${g.start}`,
      from: TRIGGER_ID,
      handle: "next",
      to: g.start,
    },
  ]
  for (const n of g.nodes)
    for (const e of exitsOf(n))
      if (e.to)
        out.push({
          id: `${n.id}:${e.handle}`,
          from: n.id,
          handle: e.handle,
          to: e.to === END_NODE ? END_ID : e.to,
          label: e.label,
        })
  return out
}

function uid(g: Graph, prefix: string): string {
  const used = new Set(g.nodes.map((n) => n.id))
  for (let i = 1; ; i++) if (!used.has(`${prefix}${i}`)) return `${prefix}${i}`
}

export function addNode(g: Graph, kind: NewKind, pos: { x: number; y: number }): { graph: Graph; id: string } | null {
  if (g.nodes.length >= MAX_NODES) return null
  const base = { pos: { x: Math.round(pos.x), y: Math.round(pos.y) } }
  let node: GraphNode
  if (kind === "condition")
    node = {
      ...base,
      id: uid(g, "cond"),
      type: "condition",
      condition: { kind: "has_tag", tag: "" },
      yes: "",
      no: "",
    }
  else if (kind === "check_follow")
    node = {
      ...base,
      id: uid(g, "follow"),
      type: "check_follow",
      yes: "",
      no: "",
    }
  else if (kind === "actions") node = { ...base, id: uid(g, "act"), type: "actions", items: [{ kind: "add_tag", tag: "" }], next: "" }
  else if (kind === "collect")
    node = {
      ...base,
      id: uid(g, "data"),
      type: "collect",
      text: "",
      fields: ["name", "phone"],
      retry_text: "",
      labels: { name: "", phone: "", email: "" },
      max_asks: 3,
      next: "",
    }
  else node = { ...base, id: uid(g, "msg"), type: "send_message", text: "" }
  return { graph: { ...g, nodes: [...g.nodes, node] }, id: node.id }
}

const retarget = (n: GraphNode, fn: (to: string) => string | undefined): GraphNode => {
  if (n.type === "check_follow" || n.type === "condition") return { ...n, yes: fn(n.yes) ?? "", no: fn(n.no) ?? "" }
  if (n.type === "collect" || n.type === "actions") return { ...n, next: fn(n.next) ?? "" }
  return {
    ...n,
    next: n.next ? fn(n.next) : undefined,
    on_max: n.on_max ? fn(n.on_max) : undefined,
    buttons: n.buttons?.map((b) => (b.type === "postback" && b.next ? { ...b, next: fn(b.next) } : b)),
    quick_replies: n.quick_replies?.map((q) => (q.next ? { ...q, next: fn(q.next) } : q)),
  }
}

/** The first node (the one the trigger points at) cannot be removed: move the trigger first. */
export function removeNode(g: Graph, id: string): Graph {
  if (id === g.start) return g
  return {
    ...g,
    nodes: g.nodes.filter((n) => n.id !== id).map((n) => retarget(n, (to) => (to === id ? undefined : to))),
  }
}

/** Points one exit of `from` at `to` (END_ID = the end). A connection from the trigger moves the start. */
export function connect(g: Graph, from: string, handle: string, to: string): Graph {
  if (to === TRIGGER_ID) return g
  if (from === TRIGGER_ID) return to === END_ID ? g : { ...g, start: to }
  const target = to === END_ID ? END_NODE : to
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      if (n.id !== from) return n
      if (n.type === "check_follow" || n.type === "condition") return handle === "yes" ? { ...n, yes: target } : handle === "no" ? { ...n, no: target } : n
      if (n.type === "collect" || n.type === "actions") return { ...n, next: target }
      if (handle === "next") return { ...n, next: target }
      if (handle === "limit") return { ...n, on_max: target }
      if (handle.startsWith("btn:"))
        return {
          ...n,
          buttons: n.buttons?.map((b) => (b.id === handle.slice(4) && b.type === "postback" ? { ...b, next: target } : b)),
        }
      if (handle.startsWith("q:"))
        return {
          ...n,
          quick_replies: n.quick_replies?.map((q) => (q.id === handle.slice(2) ? { ...q, next: target } : q)),
        }
      return n
    }),
  }
}

export function disconnect(g: Graph, from: string, handle: string): Graph {
  if (from === TRIGGER_ID) return g
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      if (n.id !== from) return n
      if (n.type === "check_follow" || n.type === "condition") return handle === "yes" ? { ...n, yes: "" } : handle === "no" ? { ...n, no: "" } : n
      if (n.type === "collect" || n.type === "actions") return { ...n, next: "" }
      if (handle === "next") return { ...n, next: undefined }
      if (handle === "limit") return { ...n, on_max: undefined }
      if (handle.startsWith("btn:"))
        return {
          ...n,
          buttons: n.buttons?.map((b) => (b.id === handle.slice(4) && b.type === "postback" ? { ...b, next: undefined } : b)),
        }
      if (handle.startsWith("q:"))
        return {
          ...n,
          quick_replies: n.quick_replies?.map((q) => (q.id === handle.slice(2) ? { ...q, next: undefined } : q)),
        }
      return n
    }),
  }
}

export function updateNode(g: Graph, id: string, patch: Partial<GraphNode>): Graph {
  return {
    ...g,
    nodes: g.nodes.map((n) => (n.id === id ? ({ ...n, ...patch } as GraphNode) : n)),
  }
}

export function setPos(g: Graph, id: string, pos: { x: number; y: number }): Graph {
  return updateNode(g, id, {
    pos: { x: Math.round(pos.x), y: Math.round(pos.y) },
  })
}

/** A reply button on a message (at most 3 buttons in all, as Instagram allows). */
export function addButton(g: Graph, id: string, type: GraphButton["type"]): Graph {
  return {
    ...g,
    nodes: g.nodes.map((n) => {
      if (n.id !== id || n.type !== "send_message" || (n.buttons?.length ?? 0) >= 3) return n
      const bid = `b${Date.now().toString(36)}${Math.floor(Math.random() * 36 ** 2).toString(36)}`
      const b: GraphButton =
        type === "url"
          ? { id: bid, type, title: "", url: "https://" }
          : type === "profile"
            ? { id: bid, type, title: "" }
            : { id: bid, type: "postback", title: "" }
      return { ...n, buttons: [...(n.buttons ?? []), b] } as SendMessageNode
    }),
  }
}

export function removeButton(g: Graph, id: string, buttonId: string): Graph {
  return {
    ...g,
    nodes: g.nodes.map((n) => (n.id === id && n.type === "send_message" ? { ...n, buttons: n.buttons?.filter((b) => b.id !== buttonId) } : n)),
  }
}

export function setCondition(g: Graph, id: string, condition: Condition): Graph {
  return updateNode(g, id, { condition } as Partial<GraphNode>)
}
