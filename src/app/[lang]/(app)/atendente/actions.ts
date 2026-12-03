"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { env } from "@/server/env"
import { secrets } from "@/server/config"
import { getActionT } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { fmt } from "@/lib/i18n/locale"
import { runTurn } from "@/server/ai/assistant"
import { AiError, httpOpenRouter, listModels } from "@/server/ai/openrouter"
import { MAX_KNOWLEDGE, type HistoryItem } from "@/server/ai/prompt"
import { getAiSettings, saveAiSettings, saveApiKey, setAiEnabled } from "@/server/ai/settings"

export type SettingsState = {
  ok?: boolean
  error?: string
  field?: "model" | "fallbackModel" | "knowledge" | "monthlyBudgetUsd" | "maxReplies"
}

const MODEL_RE = /^[\w.-]+\/[\w.:~-]+$/
const text = (form: FormData, k: string, max: number) => String(form.get(k) ?? "").trim().slice(0, max)

export async function saveSettings(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const model = text(form, "model", 120)
  const fallbackModel = text(form, "fallbackModel", 120)
  const knowledge = String(form.get("knowledge") ?? "").trim()
  const budget = Number(String(form.get("monthlyBudgetUsd") ?? "").replace(",", "."))
  const maxReplies = Number(form.get("maxReplies"))

  if (model && !MODEL_RE.test(model)) return { error: t.errModel, field: "model" }
  if (fallbackModel && !MODEL_RE.test(fallbackModel)) return { error: t.errModel, field: "fallbackModel" }
  // checks the ids against OpenRouter's list; if the list cannot be read, it trusts the format
  const known = await listModels()
  if (known.length) {
    const ids = new Set(known.map((m) => m.id))
    if (model && !ids.has(model)) return { error: t.errModelUnknown, field: "model" }
    if (fallbackModel && !ids.has(fallbackModel)) return { error: t.errModelUnknown, field: "fallbackModel" }
  }
  if (knowledge.length > MAX_KNOWLEDGE) return { error: fmt(t.errKnowledgeLong, { n: MAX_KNOWLEDGE }), field: "knowledge" }
  if (!Number.isFinite(budget) || budget < 0 || budget > 1000) return { error: t.errBudget, field: "monthlyBudgetUsd" }
  if (!Number.isInteger(maxReplies) || maxReplies < 0 || maxReplies > 50) return { error: t.errMaxReplies, field: "maxReplies" }

  const db = await getDb()
  await saveAiSettings(db, user.id, {
    model,
    fallbackModel,
    knowledge,
    assistantName: text(form, "assistantName", 60),
    businessName: text(form, "businessName", 120),
    tone: text(form, "tone", 1000),
    handoffMessage: text(form, "handoffMessage", 500),
    monthlyBudgetUsd: Math.round(budget * 100) / 100,
    maxReplies,
  })
  // without a model the AI cannot answer: it is turned off so nobody is left waiting
  if (!model) await setAiEnabled(db, user.id, false)
  refresh()
  return { ok: true }
}

export type KeyState = { ok?: boolean; error?: string }

export async function saveKey(_prev: KeyState, form: FormData): Promise<KeyState> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const key = String(form.get("apiKey") ?? "").trim()
  if (!key) return { error: t.errKeyEmpty }
  if (!/^sk-or-[\w-]{10,200}$/.test(key)) return { error: t.errKeyFormat }
  await saveApiKey(await getDb(), user.id, key, await secrets.tokenEncKey())
  refresh()
  return { ok: true }
}

export async function removeKey(): Promise<void> {
  const user = await requireUser()
  const db = await getDb()
  await saveApiKey(db, user.id, "", await secrets.tokenEncKey())
  if (!(await getAiSettings(db, user.id)).hasKey) await setAiEnabled(db, user.id, false)
  refresh()
}

export type ToggleResult = { ok: true } | { ok: false; error: string }

export async function toggleAi(enabled: boolean): Promise<ToggleResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const db = await getDb()
  if (enabled) {
    const s = await getAiSettings(db, user.id)
    if (!s.hasKey) return { ok: false, error: t.needKey }
    if (!s.model) return { ok: false, error: t.needModel }
  }
  await setAiEnabled(db, user.id, enabled)
  refresh()
  return { ok: true }
}

export type SimMessage = { direction: "in" | "out"; text: string }
export type SimResult =
  | { kind: "reply"; text: string; model: string; costUsd: number }
  | { kind: "handoff"; text: string; reason: string; costUsd: number }
  | { kind: "error"; error: string }

/** One turn of the simulator: the conversation lives only in the browser. */
export async function simulate(history: SimMessage[], message: string): Promise<SimResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const body = message.trim().slice(0, 1000)
  if (!body) return { kind: "error", error: t.simPlaceholder }
  const items: HistoryItem[] = history.slice(-30).map((h) => ({
    direction: h.direction === "out" ? "out" : "in",
    text: String(h.text ?? "").slice(0, 2000),
    byAi: h.direction === "out",
  }))
  try {
    const r = await runTurn(
      { db: await getDb(), ai: httpOpenRouter({ appUrl: env.publicUrl() }), encKey: await secrets.tokenEncKey() },
      { userId: user.id, source: "simulator", history: items, text: body },
    )
    if (r.kind === "unavailable") {
      return { kind: "error", error: r.why === "no_key" ? t.simNoKey : r.why === "no_model" ? t.simNoModel : t.simBudget }
    }
    if (r.kind === "handoff") {
      const reason = t[`reason_${r.reason}` as keyof typeof t] ?? r.reason
      return { kind: "handoff", text: r.text, reason, costUsd: r.costUsd }
    }
    return r
  } catch (e) {
    const msg = e instanceof AiError ? e.message : String(e)
    return { kind: "error", error: fmt(t.simError, { error: msg.slice(0, 200) }) }
  } finally {
    refresh()
  }
}
