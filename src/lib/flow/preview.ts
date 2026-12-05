// The phone preview of a drawn flow: the messages one person would get, in order.
// It walks the graph from the start; at a branch it takes the first way out (a reply
// button, "yes", or "next"), except when a step is selected: then it goes through that step.

import type { Message, MessageButton } from "@/lib/message"
import { END_NODE, type Graph, type GraphNode } from "@/server/engine/graph"
import { targetsOf } from "@/server/engine/validate"

const MAX_STEPS = 12

/** Shortest path of node ids from `from` to `to`, or null. */
function pathTo(g: Graph, from: string, to: string): string[] | null {
  const byId = new Map(g.nodes.map((n) => [n.id, n]))
  const prev = new Map<string, string | null>([[from, null]])
  const queue = [from]
  while (queue.length) {
    const cur = queue.shift()!
    if (cur === to) {
      const out: string[] = []
      for (let at: string | null = cur; at; at = prev.get(at) ?? null) out.unshift(at)
      return out
    }
    const n = byId.get(cur)
    if (!n) continue
    for (const t of targetsOf(n))
      if (t && t !== END_NODE && byId.has(t) && !prev.has(t)) {
        prev.set(t, cur)
        queue.push(t)
      }
  }
  return null
}

/** The ways out of a step, in the order the preview prefers them: reply buttons, "yes", "next", then the rest. */
function exitsInOrder(n: GraphNode): string[] {
  if (n.type === "check_follow" || n.type === "condition") return [n.yes, n.no]
  if (n.type === "collect" || n.type === "actions") return [n.next]
  const taps = [
    ...(n.buttons ?? []).flatMap((b) => (b.type === "postback" && b.next ? [b.next] : [])),
    ...(n.quick_replies ?? []).flatMap((q) => (q.next ? [q.next] : [])),
  ]
  return [...taps, n.next ?? "", n.on_max ?? ""]
}

function asMessage(n: GraphNode): Message | null {
  if (n.type === "collect") return { text: n.text, privateReply: false, buttons: [], quickReplies: [] }
  if (n.type !== "send_message") return null
  const buttons: MessageButton[] = (n.buttons ?? []).map((b) =>
    b.type === "url"
      ? { id: b.id, type: "url", title: b.title, url: b.url, track: false }
      : b.type === "profile"
        ? { id: b.id, type: "profile", title: b.title }
        : { id: b.id, type: "postback", title: b.title },
  )
  return { text: n.text, privateReply: !!n.private_reply, buttons, quickReplies: (n.quick_replies ?? []).map((q) => ({ id: q.id, title: q.title })) }
}

export function graphPreview(g: Graph, selectedId?: string | null): Message[] {
  const byId = new Map(g.nodes.map((n) => [n.id, n]))
  const route = selectedId && byId.has(selectedId) ? pathTo(g, g.start, selectedId) : null
  const out: Message[] = []
  const seen = new Set<string>()
  let id: string | undefined = g.start
  let step = 0
  // go through the selected step first, then carry on by the default exit
  const forced = route ?? []
  while (id && id !== END_NODE && !seen.has(id) && step++ < MAX_STEPS) {
    const n = byId.get(id)
    if (!n) break
    seen.add(id)
    const m = asMessage(n)
    if (m && (m.text.trim() || m.buttons.length)) out.push(m)
    const i = forced.indexOf(id)
    id = i >= 0 && i < forced.length - 1 ? forced[i + 1] : exitsInOrder(n).find((t) => t && t !== END_NODE && !seen.has(t) && byId.has(t))
  }
  return out
}
