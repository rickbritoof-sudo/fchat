// Turns anything a client sends (the editor, later the Coordinator API) into a Graph the
// engine can trust in shape, or null. It fixes sizes and drops unknown fields; whether the
// graph is good enough to go live is validateGraph's job, not this one's.

import { LIMITS } from "@/lib/message"
import { LEAD_FIELDS, type LeadField } from "@/lib/wizard"
import { ACTION_KINDS, CONDITION_KINDS, MAX_ACTIONS, MAX_EXTRAS, ORIGIN_CHANNELS, type Condition, type FlowAction, type Graph, type GraphButton, type GraphNode, type NodePos } from "./graph"

export const MAX_NODES = 60
const str = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "")
const opt = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 60) : undefined)
const id = (v: unknown) => str(v, 40).replace(/[^\w-]/g, "")
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {})

function pos(v: unknown): NodePos | undefined {
  const p = rec(v)
  return Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: Math.round(p.x as number), y: Math.round(p.y as number) } : undefined
}

function condition(v: unknown): Condition {
  const c = rec(v)
  const kind = CONDITION_KINDS.find((k) => k === c.kind) ?? "has_field"
  if (kind === "has_tag") return { kind, tag: str(c.tag, 60) }
  if (kind === "origin")
    return {
      kind,
      channels: arr(c.channels).filter((x): x is string => (ORIGIN_CHANNELS as readonly string[]).includes(x as string)),
    }
  if (kind === "office_hours")
    return {
      kind,
      days: arr(c.days).filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6),
      start: str(c.start, 5),
      end: str(c.end, 5),
    }
  return {
    kind: "has_field",
    field: (LEAD_FIELDS as string[]).includes(c.field as string) ? (c.field as LeadField) : "phone",
  }
}

function action(v: unknown): FlowAction | null {
  const a = rec(v)
  const kind = ACTION_KINDS.find((k) => k === a.kind)
  if (kind === "add_tag" || kind === "remove_tag") return { kind, tag: str(a.tag, 60) }
  if (kind === "set_field") return { kind, field: str(a.field, 40).replace(/[^\w]/g, ""), value: str(a.value, 200) }
  if (kind === "move_stage") return { kind, stage: str(a.stage, 40) }
  return null
}

function button(v: unknown): GraphButton | null {
  const b = rec(v)
  const base = { id: id(b.id), title: str(b.title, LIMITS.buttonTitle) }
  if (!base.id) return null
  if (b.type === "url") return { ...base, type: "url", url: str(b.url, 500) }
  if (b.type === "profile") return { ...base, type: "profile" }
  return { ...base, type: "postback", next: opt(b.next) }
}

export function cleanGraph(raw: unknown): Graph | null {
  const g = rec(raw)
  const nodes: GraphNode[] = []
  for (const r of arr(g.nodes).slice(0, MAX_NODES)) {
    const n = rec(r)
    const base = { id: id(n.id), pos: pos(n.pos) }
    if (!base.id) return null
    if (n.type === "check_follow")
      nodes.push({
        ...base,
        type: "check_follow",
        yes: str(n.yes, 60),
        no: str(n.no, 60),
      })
    else if (n.type === "condition")
      nodes.push({
        ...base,
        type: "condition",
        condition: condition(n.condition),
        yes: str(n.yes, 60),
        no: str(n.no, 60),
      })
    else if (n.type === "actions")
      nodes.push({
        ...base,
        type: "actions",
        items: arr(n.items)
          .map(action)
          .filter((a): a is FlowAction => !!a)
          .slice(0, MAX_ACTIONS),
        next: str(n.next, 60),
      })
    else if (n.type === "collect") {
      const labels = rec(n.labels)
      const ec = rec(n.email_consent)
      const consent = n.email_consent && str(ec.ask, LIMITS.text).trim() ? { ask: str(ec.ask, LIMITS.text), yes: str(ec.yes, LIMITS.quickReplyTitle) || "Sim", no: str(ec.no, LIMITS.quickReplyTitle) || "Não" } : null
      const extras = arr(n.extras)
        .slice(0, MAX_EXTRAS)
        .map((e) => ({ field: str(rec(e).field, 40).replace(/[^\w]/g, ""), ask: str(rec(e).ask, LIMITS.text), ...(rec(e).optional ? { optional: true as const } : {}) }))
        .filter((e) => e.field)
      nodes.push({
        ...base,
        type: "collect",
        text: str(n.text, LIMITS.text),
        fields: arr(n.fields).filter((f): f is LeadField => (LEAD_FIELDS as string[]).includes(f as string)),
        retry_text: str(n.retry_text, LIMITS.text),
        labels: {
          name: str(labels.name, 30),
          phone: str(labels.phone, 30),
          email: str(labels.email, 30),
        },
        max_asks: Math.min(5, Math.max(1, Math.round(Number(n.max_asks)) || 3)),
        ...(extras.length ? { extras, skip_label: str(n.skip_label, 20) || undefined } : {}),
        ...(consent ? { email_consent: consent } : {}),
        next: str(n.next, 60),
      })
    } else if (n.type === "send_message") {
      const buttons = arr(n.buttons)
        .map(button)
        .filter((b): b is GraphButton => !!b)
        .slice(0, LIMITS.buttons)
      const quick = arr(n.quick_replies)
        .slice(0, LIMITS.quickReplies)
        .map((q) => ({
          id: id(rec(q).id),
          title: str(rec(q).title, LIMITS.quickReplyTitle),
          next: opt(rec(q).next),
        }))
        .filter((q) => q.id)
      nodes.push({
        ...base,
        type: "send_message",
        text: str(n.text, LIMITS.text),
        ...(n.private_reply ? { private_reply: true } : {}),
        ...(buttons.length ? { buttons } : {}),
        ...(quick.length ? { quick_replies: quick } : {}),
        ...(opt(n.next) ? { next: opt(n.next) } : {}),
        ...(n.max_loops
          ? {
              max_loops: Math.min(10, Math.max(1, Math.round(Number(n.max_loops)) || 1)),
              on_max: opt(n.on_max),
            }
          : {}),
        ...(typeof n.step === "string" && ["dm_sent", "follow_asked", "link_sent", "reminder_sent"].includes(n.step) ? { step: n.step as "dm_sent" } : {}),
        ...(n.handoff ? { handoff: true } : {}),
      })
    } else return null
  }
  const start = str(g.start, 60)
  return nodes.length && start ? { start, nodes } : null
}
