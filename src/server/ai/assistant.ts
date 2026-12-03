// One AI turn: given the conversation and the patient's new message, decide whether
// to answer or call a person. Used by the dashboard simulator and, for real DMs, by the engine.

import type { Db } from "../db"
import type { AiClient } from "./openrouter"
import { buildMessages, type HistoryItem } from "./prompt"
import { detectHandoff, parseModelAnswer, type HandoffReason } from "./rules"
import { listLessons, MAX_LESSONS_IN_PROMPT } from "./lessons"
import { DEFAULT_HANDOFF_MESSAGE, getApiKey, getAiSettings, monthSpend, recordUsage, type AiSettings } from "./settings"

export type TurnResult =
  | { kind: "reply"; text: string; model: string; costUsd: number }
  | { kind: "handoff"; reason: HandoffReason; text: string; model?: string; costUsd: number }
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
    contactId?: string | null
    source: "dm" | "simulator"
    history: HistoryItem[]
    text: string
    /** For the simulator: settings not saved yet. */
    override?: Partial<AiSettings>
  },
): Promise<TurnResult> {
  const s = { ...(await getAiSettings(deps.db, opts.userId)), ...opts.override }

  const rule = detectHandoff(opts.text)
  if (rule) return { kind: "handoff", reason: rule, text: handoffText(s), costUsd: 0 }

  // too many AI answers in a row without the patient getting what they need
  const streak = trailingAiReplies(opts.history)
  if (s.maxReplies > 0 && streak >= s.maxReplies) return { kind: "handoff", reason: "too_many", text: handoffText(s), costUsd: 0 }

  if (!s.model.trim()) return { kind: "unavailable", why: "no_model" }
  const apiKey = await getApiKey(deps.db, opts.userId, deps.encKey)
  if (!apiKey) return { kind: "unavailable", why: "no_key" }
  if (s.monthlyBudgetUsd > 0 && (await monthSpend(deps.db, opts.userId, deps.now?.())) >= s.monthlyBudgetUsd) {
    return { kind: "unavailable", why: "budget" }
  }

  const lessons = await listLessons(deps.db, opts.userId, { enabledOnly: true, limit: MAX_LESSONS_IN_PROMPT })
  const res = await deps.ai.chat({
    apiKey,
    models: [s.model, s.fallbackModel].filter((m) => m.trim()),
    messages: buildMessages({ ...s, lessons }, opts.history, opts.text),
    privacy: s.privacyStrict,
  })
  await recordUsage(deps.db, {
    userId: opts.userId,
    contactId: opts.contactId,
    source: opts.source,
    model: res.model,
    promptTokens: res.promptTokens,
    completionTokens: res.completionTokens,
    costUsd: res.costUsd,
  })
  const parsed = parseModelAnswer(res.text)
  if (parsed.handoff) return { kind: "handoff", reason: "unknown", text: parsed.text || handoffText(s), model: res.model, costUsd: res.costUsd }
  return { kind: "reply", text: parsed.text, model: res.model, costUsd: res.costUsd }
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
