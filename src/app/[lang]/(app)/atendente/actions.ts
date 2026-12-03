"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { env } from "@/server/env"
import { secrets } from "@/server/config"
import { getActionT } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { fmt } from "@/lib/i18n/locale"
import { runTurn } from "@/server/ai/assistant"
import { AiError, FREE_ROUTER, httpOpenRouter, isEmptyAnswer, isPrivacyBlock, listModels } from "@/server/ai/openrouter"
import { addLesson, deleteLesson, updateLesson, type Lesson } from "@/server/ai/lessons"
import { draftKnowledge, ImportError, readInstagram, readWebsite } from "@/server/ai/import"
import { MAX_KNOWLEDGE, type HistoryItem } from "@/server/ai/prompt"
import { cleanWhatsappNumber, DEFAULT_WHATSAPP_BUTTON, validWhatsappNumber, whatsappLink, whatsappMessage, type ContactData } from "@/server/ai/contact-data"
import { DEFAULT_MODEL, getAiSettings, getApiKey, saveAiSettings, saveApiKey, setAiEnabled, setAnswerAll } from "@/server/ai/settings"
import {
  addKeywordTrigger,
  cleanKeywords,
  deleteTrigger,
  LINK_TITLE_MAX,
  listTriggers,
  MAX_TRIGGERS,
  MENTION_TEXT,
  pickTrigger,
  saveStoryTrigger,
  situation,
  updateTrigger,
  validLink,
  type InboundKind,
} from "@/server/ai/triggers"

export type SettingsState = {
  ok?: boolean
  error?: string
  field?: "model" | "fallbackModel" | "knowledge" | "monthlyBudgetUsd" | "maxReplies" | "whatsappNumber"
}

const MODEL_RE = /^[\w.-]+\/[\w.:~-]+$/
const text = (form: FormData, k: string, max: number) => String(form.get(k) ?? "").trim().slice(0, max)

export async function saveSettings(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const model = text(form, "model", 120) || DEFAULT_MODEL
  const fallbackModel = text(form, "fallbackModel", 120)
  const knowledge = String(form.get("knowledge") ?? "").trim()
  const budget = Number(String(form.get("monthlyBudgetUsd") ?? "").replace(",", "."))
  const maxReplies = Number(form.get("maxReplies"))

  if (model && !MODEL_RE.test(model)) return { error: t.errModel, field: "model" }
  if (fallbackModel && !MODEL_RE.test(fallbackModel)) return { error: t.errModel, field: "fallbackModel" }
  // checks the ids against OpenRouter's list; if the list cannot be read, it trusts the format
  const known = await listModels()
  if (known.length) {
    const ids = new Set([...known.map((m) => m.id), FREE_ROUTER])
    if (model && !ids.has(model)) return { error: t.errModelUnknown, field: "model" }
    if (fallbackModel && !ids.has(fallbackModel)) return { error: t.errModelUnknown, field: "fallbackModel" }
  }
  if (knowledge.length > MAX_KNOWLEDGE) return { error: fmt(t.errKnowledgeLong, { n: MAX_KNOWLEDGE }), field: "knowledge" }
  if (!Number.isFinite(budget) || budget < 0 || budget > 1000) return { error: t.errBudget, field: "monthlyBudgetUsd" }
  if (!Number.isInteger(maxReplies) || maxReplies < 0 || maxReplies > 50) return { error: t.errMaxReplies, field: "maxReplies" }
  const whatsappNumber = cleanWhatsappNumber(text(form, "whatsappNumber", 40))
  if (whatsappNumber && !validWhatsappNumber(whatsappNumber)) return { error: t.errWhatsapp, field: "whatsappNumber" }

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
    privacyStrict: form.get("privacyStrict") === "on",
    fillContacts: form.get("fillContacts") === "on",
    whatsappNumber,
    whatsappButton: text(form, "whatsappButton", 20),
    whatsappMessage: text(form, "whatsappMessage", 500),
  })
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
/** What the AI would save in the contact, and the WhatsApp button it would send. */
export type SimExtras = {
  data?: ContactData | null
  whatsapp?: { title: string; url: string; message: string } | null
  /** The trigger that fired and the link button it sends. */
  trigger?: { name: string; link: { title: string; url: string } | null } | null
}
export type SimResult =
  | ({ kind: "reply"; text: string; model: string; costUsd: number } & SimExtras)
  | ({ kind: "handoff"; text: string; reason: string; costUsd: number } & SimExtras)
  | { kind: "error"; error: string }

/** One turn of the simulator: the conversation lives only in the browser. */
export async function simulate(history: SimMessage[], message: string, as: InboundKind = "text"): Promise<SimResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const kind: InboundKind = as === "story_reply" || as === "story_mention" ? as : "text"
  const body = message.trim().slice(0, 1000)
  if (!body && kind !== "story_mention") return { kind: "error", error: t.simPlaceholder }
  const db = await getDb()
  const trigger = pickTrigger(await listTriggers(db, user.id), kind, body)
  const items: HistoryItem[] = history.slice(-30).map((h) => ({
    direction: h.direction === "out" ? "out" : "in",
    text: String(h.text ?? "").slice(0, 2000),
    byAi: h.direction === "out",
  }))
  try {
    const r = await runTurn(
      { db: await getDb(), ai: httpOpenRouter({ appUrl: env.publicUrl() }), encKey: await secrets.tokenEncKey() },
      {
        userId: user.id,
        source: "simulator",
        history: items,
        text: kind === "story_mention" ? MENTION_TEXT : body,
        situation: situation(kind, trigger),
      },
    )
    if (r.kind === "unavailable") {
      return { kind: "error", error: r.why === "no_key" ? t.simNoKey : r.why === "no_model" ? t.simNoModel : t.simBudget }
    }
    const link = trigger?.linkUrl && trigger.linkTitle && r.kind === "reply" ? { title: trigger.linkTitle, url: trigger.linkUrl } : null
    const name = !trigger
      ? null
      : trigger.kind === "keyword"
        ? trigger.keywords.join(", ")
        : trigger.kind === "story_reply"
          ? t.trigStoryReply
          : t.trigStoryMention
    const extras: SimExtras = { data: r.data ?? null, whatsapp: null, trigger: name ? { name, link } : null }
    if (r.whatsapp) {
      const s = await getAiSettings(await getDb(), user.id)
      const message = whatsappMessage(s.whatsappMessage, {
        nome: r.data?.fields.nome,
        interesse: r.data?.fields.interesse,
        telefone: r.data?.fields.telefone,
        resumo: r.data?.summary,
      })
      extras.whatsapp = { title: s.whatsappButton.trim() || DEFAULT_WHATSAPP_BUTTON, url: whatsappLink(s.whatsappNumber, message), message }
    }
    if (r.kind === "handoff") {
      const reason = t[`reason_${r.reason}` as keyof typeof t] ?? r.reason
      return { kind: "handoff", text: r.text, reason, costUsd: r.costUsd, ...extras }
    }
    return { kind: "reply", text: r.text, model: r.model, costUsd: r.costUsd, ...extras }
  } catch (e) {
    if (isPrivacyBlock(e)) return { kind: "error", error: t.errPrivacyBlock }
    if (isEmptyAnswer(e)) return { kind: "error", error: t.errEmptyAnswer }
    const msg = e instanceof AiError ? e.message : String(e)
    return { kind: "error", error: fmt(t.simError, { error: msg.slice(0, 200) }) }
  } finally {
    refresh()
  }
}

// ─── fill with AI ────────────────────────────────────────────────────────

export type ImportResult = { ok: true; draft: string; sources: string[] } | { ok: false; error: string }

/** Reads the website and/or the connected Instagram and returns a draft. Nothing is saved. */
export async function importKnowledge(url: string, useInstagram: boolean): Promise<ImportResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const db = await getDb()
  const encKey = await secrets.tokenEncKey()
  const s = await getAiSettings(db, user.id)
  const apiKey = await getApiKey(db, user.id, encKey)
  if (!apiKey) return { ok: false, error: t.simNoKey }
  if (!url.trim() && !useInstagram) return { ok: false, error: t.importNeedSource }
  const parts: string[] = []
  const used: string[] = []
  try {
    if (url.trim()) {
      parts.push(await readWebsite(url.slice(0, 300)))
      used.push(t.importFromSite)
    }
    if (useInstagram) {
      parts.push(await readInstagram(db, user.id, encKey, { apiVersion: env.apiVersion() }))
      used.push(t.importFromInstagram)
    }
    const draft = await draftKnowledge(
      { db, ai: httpOpenRouter({ appUrl: env.publicUrl() }) },
      {
        userId: user.id,
        apiKey,
        models: [s.model, s.fallbackModel].filter(Boolean),
        privacy: s.privacyStrict,
        businessName: s.businessName,
        sources: parts.join("\n\n"),
      },
    )
    return { ok: true, draft, sources: used }
  } catch (e) {
    if (e instanceof ImportError) {
      const msg = { bad_url: t.importBadUrl, blocked: t.importBlocked, fetch: t.importFetch, empty: t.importFetch, no_instagram: t.importNoInstagram, instagram_fetch: t.importInstagramFetch }[e.code]
      return { ok: false, error: msg }
    }
    if (isPrivacyBlock(e)) return { ok: false, error: t.errPrivacyBlock }
    if (isEmptyAnswer(e)) return { ok: false, error: t.errEmptyAnswer }
    return { ok: false, error: fmt(t.simError, { error: (e instanceof AiError ? e.message : String(e)).slice(0, 200) }) }
  }
}

// ─── lessons (the AI's "brain") ──────────────────────────────────────────

export type LessonResult = { ok: true } | { ok: false; error: string }

export async function saveLesson(input: { kind: Lesson["kind"]; question?: string; answer: string; source?: "manual" | "simulator" }): Promise<LessonResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const kind = input.kind === "rule" ? "rule" : "example"
  if (!input.answer?.trim()) return { ok: false, error: t.lessonEmpty }
  if (kind === "example" && !input.question?.trim()) return { ok: false, error: t.lessonNeedQuestion }
  await addLesson(await getDb(), user.id, { kind, question: input.question, answer: input.answer, source: input.source === "simulator" ? "simulator" : "manual" })
  refresh()
  return { ok: true }
}

export async function editLesson(id: string, patch: { question?: string; answer?: string; enabled?: boolean }): Promise<LessonResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  if (patch.answer !== undefined && !patch.answer.trim()) return { ok: false, error: t.lessonEmpty }
  const ok = await updateLesson(await getDb(), user.id, id, patch)
  refresh()
  return ok ? { ok: true } : { ok: false, error: t.lessonNotFound }
}

export async function removeLesson(id: string): Promise<void> {
  const user = await requireUser()
  await deleteLesson(await getDb(), user.id, id)
  refresh()
}

// ─── triggers: keywords and stories ──────────────────────────────────────

export type TriggerResult = { ok: true } | { ok: false; error: string }
type TriggerForm = { keywords?: string; instruction: string; linkTitle?: string; linkUrl?: string }

function checkTrigger(f: TriggerForm, t: Awaited<ReturnType<typeof getActionT>>["t"]["ai"], o: { keywords: boolean; instruction: boolean }): string | null {
  if (o.keywords && !cleanKeywords(splitWords(f.keywords ?? "")).length) return t.errTrigKeywords
  if (o.instruction && !f.instruction.trim()) return t.errTrigInstruction
  const url = (f.linkUrl ?? "").trim()
  if (url && !validLink(url)) return t.errTrigLink
  const title = (f.linkTitle ?? "").trim()
  if (url && (!title || title.length > LINK_TITLE_MAX)) return t.errTrigLinkTitle
  return null
}
const splitWords = (s: string) => s.split(/[,;\n]/)

export async function createKeywordTrigger(f: TriggerForm): Promise<TriggerResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const error = checkTrigger(f, t, { keywords: true, instruction: true })
  if (error) return { ok: false, error }
  const db = await getDb()
  if ((await listTriggers(db, user.id)).filter((x) => x.kind === "keyword").length >= MAX_TRIGGERS) {
    return { ok: false, error: fmt(t.errTrigMax, { n: MAX_TRIGGERS }) }
  }
  await addKeywordTrigger(db, user.id, { ...f, keywords: splitWords(f.keywords ?? "") })
  refresh()
  return { ok: true }
}

export async function editKeywordTrigger(id: string, f: Partial<TriggerForm> & { enabled?: boolean }): Promise<TriggerResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  if (f.instruction !== undefined) {
    const error = checkTrigger(f as TriggerForm, t, { keywords: true, instruction: true })
    if (error) return { ok: false, error }
  }
  const ok = await updateTrigger(await getDb(), user.id, id, {
    ...(f.instruction !== undefined
      ? { instruction: f.instruction, keywords: splitWords(f.keywords ?? ""), linkTitle: f.linkTitle ?? "", linkUrl: f.linkUrl ?? "" }
      : {}),
    ...(f.enabled !== undefined ? { enabled: f.enabled } : {}),
  })
  refresh()
  return ok ? { ok: true } : { ok: false, error: t.errTrigNotFound }
}

export async function removeKeywordTrigger(id: string): Promise<void> {
  const user = await requireUser()
  await deleteTrigger(await getDb(), user.id, id)
  refresh()
}

export async function saveStory(kind: "story_reply" | "story_mention", f: TriggerForm & { enabled: boolean }): Promise<TriggerResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  if (kind !== "story_reply" && kind !== "story_mention") return { ok: false, error: t.errTrigNotFound }
  // a mention has no text: without an instruction the AI would not know what to say
  const error = checkTrigger(f, t, { keywords: false, instruction: kind === "story_mention" && f.enabled })
  if (error) return { ok: false, error }
  await saveStoryTrigger(await getDb(), user.id, kind, {
    instruction: f.instruction,
    linkTitle: f.linkTitle,
    linkUrl: f.linkUrl,
    enabled: Boolean(f.enabled),
  })
  refresh()
  return { ok: true }
}

export async function changeAnswerAll(answerAll: boolean): Promise<void> {
  const user = await requireUser()
  await setAnswerAll(await getDb(), user.id, answerAll)
  refresh()
}
