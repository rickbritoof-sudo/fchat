// An automation's graph, automation_versions.graph, and its translation into
// Instagram messages. The wizard of milestone 2 and the visual editor of milestone 4
// produce this same format.

import type { IgMessage } from "../instagram"
import type { LeadField } from "@/lib/wizard"

export type FunnelStep = "dm_sent" | "follow_asked" | "link_sent" | "reminder_sent"

export type GraphButton =
  | { id: string; type: "postback"; title: string; next?: string }
  | { id: string; type: "url"; title: string; url: string }
  | { id: string; type: "profile"; title: string }

/** Where the editor drew the node. The engine ignores it. */
export type NodePos = { x: number; y: number }

export type SendMessageNode = {
  id: string
  pos?: NodePos
  type: "send_message"
  private_reply?: boolean
  text: string
  buttons?: GraphButton[]
  quick_replies?: { id: string; title: string; next?: string }[]
  next?: string
  /** how many times this node can repeat in one run, as with "Following" */
  max_loops?: number
  on_max?: string
  step?: FunnelStep
  /** After sending, the conversation goes to a person (an "call the team" button). */
  handoff?: boolean
  /** Internal: a question of a "collect" step. Its quick replies come back as the person's typed answer. */
  input?: true
}

export type CheckFollowNode = { id: string; pos?: NodePos; type: "check_follow"; yes: string; no: string }

/**
 * Asks for data and waits for the person's text answer. Whatever it finds (name, phone,
 * e-mail) is saved on the contact; it asks again for what is missing, `max_asks` times in all,
 * and only then goes on to `next`. With data still missing after that, the conversation goes
 * to the team (`on_max` is never the material).
 */
/** One more question of a collect step: any field of the account, asked on its own. */
export type CollectExtra = { field: string; ask: string; optional?: boolean }
export const MAX_EXTRAS = 5

export type EmailConsent = { ask: string; yes: string; no: string }

export type CollectNode = {
  id: string
  pos?: NodePos
  type: "collect"
  text: string
  fields: LeadField[]
  /** The reminder, with {missing} for what is still missing, named with `labels`. */
  retry_text: string
  labels: Record<LeadField, string>
  max_asks: number
  /** Questions about other fields, asked one at a time after name/phone/e-mail. */
  extras?: CollectExtra[]
  /** Text of the "skip" quick reply of an optional question. */
  skip_label?: string
  /** After the e-mail is given: asks if the person agrees to receive e-mails, with two buttons. */
  email_consent?: EmailConsent
  next: string
}

/**
 * What a "Condition" node asks about the person. No AI: each one is a plain fact in the CRM.
 *  - has_field: the person already gave this data (name, phone, e-mail)
 *  - has_tag: the contact has this tag (by name, in this account)
 *  - origin: the contact first came through one of these channels (contacts.source_channel)
 *  - office_hours: now falls inside this schedule, in the owner's time zone
 */
export type Condition =
  | { kind: "has_field"; field: LeadField }
  | { kind: "has_tag"; tag: string }
  | { kind: "origin"; channels: string[] }
  | { kind: "office_hours"; days: number[]; start: string; end: string }

export const CONDITION_KINDS = ["has_field", "has_tag", "origin", "office_hours"] as const
export const ORIGIN_CHANNELS = ["instagram_comment", "instagram_dm", "instagram_story", "facebook_comment", "facebook_dm", "whatsapp", "threads", "manual"] as const

/** If/else: goes to `yes` when the condition is true, to `no` otherwise. */
export type ConditionNode = { id: string; pos?: NodePos; type: "condition"; condition: Condition; yes: string; no: string }

/**
 * Things a flow does to the contact without sending anything: tag, set a field, move the
 * card in the funnel. Always inside the account of the run.
 */
export type FlowAction =
  | { kind: "add_tag"; tag: string }
  | { kind: "remove_tag"; tag: string }
  | { kind: "set_field"; field: string; value: string }
  | { kind: "move_stage"; stage: string }

export const ACTION_KINDS = ["add_tag", "remove_tag", "set_field", "move_stage"] as const
export const MAX_ACTIONS = 8

/** Runs `items` in order and goes on to `next`. Never waits and never sends a message. */
export type ActionsNode = { id: string; pos?: NodePos; type: "actions"; items: FlowAction[]; next: string }

export type GraphNode = SendMessageNode | CheckFollowNode | CollectNode | ConditionNode | ActionsNode

export type Graph = { start: string; nodes: GraphNode[] }

/** A `next`/`yes` pointing here ends the run as done. */
export const END_NODE = "end"

export function findNode(g: Graph, id: string | null | undefined): GraphNode | undefined {
  return id ? g.nodes.find((n) => n.id === id) : undefined
}

/** The node waits for a tap if it has any reply button or quick reply. */
export function waitsForTap(n: SendMessageNode): boolean {
  return Boolean(n.buttons?.some((b) => b.type === "postback") || n.quick_replies?.length)
}

/** Next node when a button or quick reply of this node is tapped. */
export function nextAfterTap(n: SendMessageNode, buttonId: string): { found: boolean; next?: string } {
  const b = n.buttons?.find((x) => x.id === buttonId)
  if (b) return { found: true, next: b.type === "postback" ? b.next : undefined }
  const q = n.quick_replies?.find((x) => x.id === buttonId)
  if (q) return { found: true, next: q.next }
  return { found: false }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const payloadFor = (runId: string, buttonId: string) => `r:${runId}:${buttonId}`

/** The payload of a quick reply that answers a collect question (see engine onTap). */
export function parseInputPayload(payload: string | undefined): { runId: string } | null {
  const m = payload?.match(/^c:([^:]+):[\w-]{1,40}$/)
  return m && UUID.test(m[1]) ? { runId: m[1] } : null
}


export function parsePayload(payload: string | undefined): { runId: string; buttonId: string } | null {
  const m = payload?.match(/^r:([^:]+):([\w-]{1,40})$/)
  return m && UUID.test(m[1]) ? { runId: m[1], buttonId: m[2] } : null
}

/** profileUrl: where the "follow" button points; by default the Instagram profile. */
export function toIgMessage(n: SendMessageNode, runId: string, username: string, profileUrl?: string): IgMessage {
  if (n.buttons?.length) {
    return {
      attachment: {
        type: "template",
        payload: {
          template_type: "button",
          text: n.text,
          buttons: n.buttons.map((b) =>
            b.type === "postback"
              ? { type: "postback" as const, title: b.title, payload: payloadFor(runId, b.id) }
              : {
                  type: "web_url" as const,
                  title: b.title,
                  url: b.type === "url" ? b.url : (profileUrl ?? `https://www.instagram.com/${username}`),
                },
          ),
        },
      },
    }
  }
  if (n.quick_replies?.length) {
    return {
      text: n.text,
      quick_replies: n.quick_replies.map((q) => ({ content_type: "text" as const, title: q.title, payload: n.input ? `c:${runId}:${q.id}` : payloadFor(runId, q.id) })),
    }
  }
  return { text: n.text }
}

/** The core automation: comment → DM → do you follow me? → link. */
export function commentToDmGraph(o: {
  opening: string
  openingButton: string
  followPrompt: string
  followedButton: string
  linkText: string
  links: { title: string; url: string }[]
  maxFollowAsks?: number
  /** Text of the button that opens the profile, in the language of the other texts. */
  profileButton?: string
}): Graph {
  return {
    start: "open",
    nodes: [
      {
        id: "open",
        type: "send_message",
        private_reply: true,
        text: o.opening,
        buttons: [{ id: "yes", type: "postback", title: o.openingButton, next: "check" }],
        step: "dm_sent",
      },
      { id: "check", type: "check_follow", yes: "link", no: "ask" },
      {
        id: "ask",
        type: "send_message",
        text: o.followPrompt,
        buttons: [
          { id: "profile", type: "profile", title: o.profileButton ?? "Ir al perfil" },
          { id: "done", type: "postback", title: o.followedButton, next: "check" },
        ],
        // 0 = until they follow, no limit
        ...(o.maxFollowAsks === 0 ? {} : { max_loops: o.maxFollowAsks ?? 3, on_max: "link" }),
        step: "follow_asked",
      },
      {
        id: "link",
        type: "send_message",
        text: o.linkText,
        buttons: o.links.slice(0, 3).map((l, i) => ({ id: `l${i}`, type: "url" as const, title: l.title, url: l.url })),
        step: "link_sent",
      },
    ],
  }
}
