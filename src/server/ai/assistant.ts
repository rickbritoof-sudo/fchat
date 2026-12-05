// One AI turn: given the conversation and the patient's new message, decide whether
// to answer or call a person. Used by the dashboard simulator and, for real DMs, by the engine.

import type { Db } from "../db"
import type { AiClient } from "./openrouter"
import { buildMessages, type HistoryItem, type PromptConfig } from "./prompt"
import { detectHandoff, parseModelAnswer, type HandoffReason } from "./rules"
import { listLessons, MAX_LESSONS_IN_PROMPT } from "./lessons"
import { listEnabledSkills, selectSkills } from "./skills"
import { ownAgent } from "./agents"
import { extractData, extractWhatsapp, validWhatsappNumber, type ContactData } from "./contact-data"
import { DEFAULT_HANDOFF_MESSAGE, getApiKey, getAiKeys, getAiSettings, monthSpend, recordUsage, type AiSettings } from "./settings"

/** What comes with an answer: the data the AI found and whether to send the WhatsApp button. */
type Extras = { data?: ContactData | null; whatsapp?: boolean }

export type TurnResult =
  | ({ kind: "reply"; text: string; model: string; costUsd: number } & Extras)
  | ({ kind: "handoff"; reason: HandoffReason; text: string; model?: string; costUsd: number } & Extras)
  /** The AI cannot run: no key, no model or the monthly limit was reached. Nothing is sent. */
  | { kind: "unavailable"; why: "no_key" | "no_model" | "budget" }

export type TurnDeps = { db: Db; ai: AiClient; encKey: string; now?: () => Date }

export function handoffText(s: Pick<AiSettings, "handoffMessage">): string {
  return s.handoffMessage.trim() || DEFAULT_HANDOFF_MESSAGE
}

export async function runTurn(
  deps: TurnDeps,
  opts: {
    userId: string
    /** The agent that answers (the first one when not given). */
    agentId?: string | null
    contactId?: string | null
    source: "dm" | "simulator" | "followup" | "comment"
    history: HistoryItem[]
    text: string
    /** For the simulator: settings not saved yet. */
    override?: Partial<AiSettings>
    /** What is already known about the contact (real DMs). */
    contact?: PromptConfig["contact"]
    /** What fired this answer: keyword, story reply or mention, with the team's instruction. */
    situation?: PromptConfig["situation"]
  },
): Promise<TurnResult> {
  const agentId = await ownAgent(deps.db, opts.userId, opts.agentId)
  const s = { ...(await getAiSettings(deps.db, opts.userId, agentId)), ...opts.override }
  const hasWhatsapp = validWhatsappNumber(s.whatsappNumber)

  const rule = detectHandoff(opts.text)
  // asked for a person or urgent: the WhatsApp button goes with the notice, when there is one
  if (rule) {
    const whatsapp = hasWhatsapp && (rule === "asked_human" || rule === "urgent")
    return { kind: "handoff", reason: rule, text: handoffText(s), costUsd: 0, ...(whatsapp ? { whatsapp } : {}) }
  }

  // too many AI answers in a row without the patient getting what they need
  const streak = trailingAiReplies(opts.history)
  if (s.maxReplies > 0 && streak >= s.maxReplies) return { kind: "handoff", reason: "too_many", text: handoffText(s), costUsd: 0 }

  if (!s.model.trim()) return { kind: "unavailable", why: "no_model" }
  const apiKey = await getApiKey(deps.db, opts.userId, deps.encKey)
  if (!apiKey) return { kind: "unavailable", why: "no_key" }
  if (s.monthlyBudgetUsd > 0 && (await monthSpend(deps.db, opts.userId, deps.now?.())) >= s.monthlyBudgetUsd) {
    return { kind: "unavailable", why: "budget" }
  }

  const allLessons = await listLessons(deps.db, opts.userId, { enabledOnly: true, limit: MAX_LESSONS_IN_PROMPT, agentId })
  // progressive disclosure: only name + description of each skill, the body of the ones that match
  const allSkills = agentId ? await listEnabledSkills(deps.db, agentId) : []
  const loaded = selectSkills(allSkills, { source: opts.source, text: opts.text })
  const loadedIds = new Set(loaded.map((k) => k.id))
  // a lesson of a skill goes along only when that skill is loaded; loose lessons always do
  const lessons = allLessons.filter((l) => !l.skillId || loadedIds.has(l.skillId))
  const skills = allSkills.length ? { all: allSkills, loaded } : undefined
  const res = await deps.ai.chat({
    apiKey,
    keys: await getAiKeys(deps.db, opts.userId, deps.encKey),
    models: [s.model, s.fallbackModel].filter((m) => m.trim()),
    messages: buildMessages({ ...s, lessons, whatsapp: hasWhatsapp, contact: opts.contact, situation: opts.situation, skills }, opts.history, opts.text),
    privacy: s.privacyStrict,
  })
  await recordUsage(deps.db, {
    userId: opts.userId,
    agentId,
    contactId: opts.contactId,
    source: opts.source,
    model: res.model,
    promptTokens: res.promptTokens,
    completionTokens: res.completionTokens,
    costUsd: res.costUsd,
  })
  const { text: withoutData, data } = extractData(res.text)
  const wa = extractWhatsapp(withoutData)
  const parsed = parseModelAnswer(wa.text)
  const extras: Extras = { data: s.fillContacts ? data : null, whatsapp: hasWhatsapp && wa.whatsapp }
  if (parsed.handoff) return { kind: "handoff", reason: "unknown", text: parsed.text || handoffText(s), model: res.model, costUsd: res.costUsd, ...extras }
  if (!parsed.text && !extras.whatsapp) return { kind: "handoff", reason: "unknown", text: handoffText(s), model: res.model, costUsd: res.costUsd, ...extras }
  return { kind: "reply", text: parsed.text, model: res.model, costUsd: res.costUsd, ...extras }
}

/** AI answers since a person last wrote in the conversation (or since it started). */
export function trailingAiReplies(history: HistoryItem[]): number {
  let n = 0
  for (const h of history) {
    if (h.direction !== "out") continue
    if (h.byAi) n++
    else if (h.byHuman) n = 0
  }
  return n
}
