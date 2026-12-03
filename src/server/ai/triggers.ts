// AI triggers: special cases where the AI follows an instruction written by the team.
//
//   keyword       someone DMs a word ("PREÇO", "AVALIAÇÃO")  → instruction + optional link
//   story_reply   someone replies to one of the business's stories
//   story_mention someone mentions the business in their own story (no text arrives)
//
// The AI writes every answer; the trigger only tells it what to do in that case.
// A mention is answered at most once a day per person, so tagging in many stories
// does not become a flood of messages.

import type { Db } from "../db"
import { matchesKeyword, normalizeKeyword } from "@/lib/keywords"
import { ownAgent } from "./agents"

export type TriggerKind = "keyword" | "story_reply" | "story_mention"
export type InboundKind = "text" | "story_reply" | "story_mention"

export type AiTrigger = {
  id: string
  kind: TriggerKind
  keywords: string[]
  instruction: string
  linkTitle: string
  linkUrl: string
  enabled: boolean
  hits7d: number
}

export const MAX_TRIGGERS = 30
export const MAX_KEYWORDS = 20
export const MAX_INSTRUCTION = 1000
export const LINK_TITLE_MAX = 20
/** A mention of the business in a story gets at most one answer per person in this time. */
export const MENTION_COOLDOWN_MS = 24 * 3600_000

/** What the AI receives in place of the text when a story mention arrives (nothing is written). */
export const MENTION_TEXT = "(A pessoa marcou a clínica num story dela.)"

type Row = {
  id: string
  kind: TriggerKind
  keywords: string[]
  instruction: string
  link_title: string
  link_url: string
  enabled: boolean
  hits_7d?: string | number
}
const toTrigger = (r: Row): AiTrigger => ({
  id: r.id,
  kind: r.kind,
  keywords: r.keywords,
  instruction: r.instruction,
  linkTitle: r.link_title,
  linkUrl: r.link_url,
  enabled: r.enabled,
  hits7d: Number(r.hits_7d ?? 0),
})

export const cleanKeywords = (words: string[]) => [...new Set(words.map(normalizeKeyword).filter(Boolean))].slice(0, MAX_KEYWORDS)

export function validLink(url: string): boolean {
  try {
    const u = new URL(url)
    return u.protocol === "https:" && u.hostname.includes(".")
  } catch {
    return false
  }
}

/** The triggers of one agent (the first one when none is given; none for null). */
export async function listTriggers(db: Db, userId: string, agentId?: string | null): Promise<AiTrigger[]> {
  const agent = await ownAgent(db, userId, agentId)
  if (!agent) return []
  const rows = await db.query<Row>(
    `select t.*, (select count(*) from ai_trigger_hits h where h.trigger_id = t.id and h.created_at > now() - interval '7 days') hits_7d
     from ai_triggers t where t.user_id = $1 and t.agent_id = $2 order by t.created_at, t.id`,
    [userId, agent],
  )
  return rows.map(toTrigger)
}

export type TriggerInput = { keywords?: string[]; instruction: string; linkTitle?: string; linkUrl?: string; enabled?: boolean }

function values(t: TriggerInput) {
  const linkUrl = (t.linkUrl ?? "").trim()
  const linkTitle = (t.linkTitle ?? "").trim().slice(0, LINK_TITLE_MAX)
  return {
    keywords: cleanKeywords(t.keywords ?? []),
    instruction: t.instruction.trim().slice(0, MAX_INSTRUCTION),
    linkTitle: linkUrl ? linkTitle : "",
    linkUrl,
  }
}

export async function addKeywordTrigger(db: Db, userId: string, t: TriggerInput, agentId?: string): Promise<AiTrigger> {
  const agent = await ownAgent(db, userId, agentId)
  if (!agent) throw new Error("agent not found")
  const v = values(t)
  const [r] = await db.query<Row>(
    `insert into ai_triggers (user_id, agent_id, kind, keywords, instruction, link_title, link_url) values ($1, $6, 'keyword', $2, $3, $4, $5) returning *`,
    [userId, v.keywords, v.instruction, v.linkTitle, v.linkUrl, agent],
  )
  return toTrigger(r)
}

/** Edits a trigger of this user; returns false if it is not theirs. */
export async function updateTrigger(db: Db, userId: string, id: string, t: Partial<TriggerInput>): Promise<boolean> {
  const sets: string[] = []
  const params: unknown[] = [id, userId]
  const set = (col: string, v: unknown) => {
    params.push(v)
    sets.push(`${col} = $${params.length}`)
  }
  if (t.instruction !== undefined) {
    const v = values({ ...t, instruction: t.instruction })
    set("instruction", v.instruction)
    if (t.keywords !== undefined) set("keywords", v.keywords)
    if (t.linkUrl !== undefined) {
      set("link_url", v.linkUrl)
      set("link_title", v.linkTitle)
    }
  }
  if (t.enabled !== undefined) set("enabled", t.enabled)
  if (!sets.length) return true
  const rows = await db.query(`update ai_triggers set ${sets.join(", ")} where id = $1 and user_id = $2 returning id`, params)
  return rows.length > 0
}

/** The single configuration of a story case, created or replaced. */
export async function saveStoryTrigger(
  db: Db,
  userId: string,
  kind: "story_reply" | "story_mention",
  t: TriggerInput & { enabled: boolean },
  agentId?: string,
): Promise<boolean> {
  const agent = await ownAgent(db, userId, agentId)
  if (!agent) return false
  const v = values(t)
  await db.query(
    `insert into ai_triggers (user_id, agent_id, kind, instruction, link_title, link_url, enabled) values ($1, $7, $2, $3, $4, $5, $6)
     on conflict (agent_id, kind) where kind <> 'keyword' do update set
       instruction = excluded.instruction, link_title = excluded.link_title, link_url = excluded.link_url, enabled = excluded.enabled`,
    [userId, kind, v.instruction, v.linkTitle, v.linkUrl, t.enabled, agent],
  )
  return true
}

export async function deleteTrigger(db: Db, userId: string, id: string) {
  await db.query(`delete from ai_triggers where id = $1 and user_id = $2 and kind = 'keyword'`, [id, userId])
}

/** The enabled trigger for this message, if any. Keywords: the oldest rule that matches wins. */
export function pickTrigger(triggers: AiTrigger[], kind: InboundKind, text: string): AiTrigger | null {
  const on = triggers.filter((t) => t.enabled)
  if (kind === "story_mention") return on.find((t) => t.kind === "story_mention") ?? null
  if (kind === "story_reply") {
    const story = on.find((t) => t.kind === "story_reply")
    if (story) return story
  }
  if (!text.trim()) return null
  return on.find((t) => t.kind === "keyword" && t.keywords.some((k) => matchesKeyword(text, k))) ?? null
}

/** Whether this trigger may answer this person now (the daily limit of mentions). */
export async function allowedNow(db: Db, trigger: AiTrigger, contactId: string, now = new Date()): Promise<boolean> {
  if (trigger.kind !== "story_mention") return true
  const [last] = await db.query<{ created_at: Date }>(
    `select created_at from ai_trigger_hits where trigger_id = $1 and contact_id = $2 order by created_at desc limit 1`,
    [trigger.id, contactId],
  )
  return !last || now.getTime() - last.created_at.getTime() >= MENTION_COOLDOWN_MS
}

export async function recordHit(db: Db, triggerId: string, contactId: string) {
  await db.query(`insert into ai_trigger_hits (trigger_id, contact_id) values ($1, $2)`, [triggerId, contactId])
}

/** The text for the prompt that tells the AI what happened and what the team wants. */
export function situation(kind: InboundKind, trigger: AiTrigger | null): { what: string; instruction: string; link: string } | null {
  const what =
    kind === "story_mention"
      ? "A pessoa marcou a clínica num story dela (não escreveu nada). Agradeça de um jeito caloroso e pessoal."
      : kind === "story_reply"
        ? "A pessoa respondeu a um story da clínica. A mensagem dela é uma reação a esse story; você não vê o story."
        : trigger
          ? `A pessoa escreveu a palavra-chave «${trigger.keywords.join("», «")}».`
          : ""
  if (!what && !trigger) return null
  return {
    what,
    instruction: trigger?.instruction.trim() ?? "",
    link: trigger?.linkUrl && trigger.linkTitle ? trigger.linkTitle : "",
  }
}
