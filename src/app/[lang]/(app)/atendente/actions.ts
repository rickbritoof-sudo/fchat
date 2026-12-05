"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { env } from "@/server/env"
import { secrets } from "@/server/config"
import { getActionT } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { fmt } from "@/lib/i18n/locale"
import { runTurn } from "@/server/ai/assistant"
import { AiError, FREE_ROUTER, isEmptyAnswer, isPrivacyBlock, listModels } from "@/server/ai/openrouter"
import { cleanProvider, httpAi, type Provider } from "@/server/ai/client"
import { isMetaModel, META_DEFAULT_MODEL, validMetaKey } from "@/server/ai/meta"
import { addLesson, deleteLesson, undoLesson, updateLesson, type Lesson } from "@/server/ai/lessons"
import { cleanLearningMode } from "@/server/ai/guardrails"
import { draftKnowledge, ImportError, readInstagram, readWebsite } from "@/server/ai/import"
import { MAX_KNOWLEDGE, type HistoryItem } from "@/server/ai/prompt"
import { cleanWhatsappNumber, DEFAULT_WHATSAPP_BUTTON, validWhatsappNumber, whatsappLink, whatsappMessage, type ContactData } from "@/server/ai/contact-data"
import {
  DEFAULT_MODEL,
  disableAllAgents,
  getAiSettings,
  getAiKeys,
  getApiKey,
  saveAgentSettings,
  saveBehavior,
  saveApiKey,
  saveModelSettings,
  saveProvider,
  setAiEnabled,
  setAnswerAll,
  setAnswerComments,
} from "@/server/ai/settings"
import { cleanAgentName, createAgent, deleteAgent, MAX_AGENTS, ownAgent, renameAgent, setAccountAgent } from "@/server/ai/agents"
import { createSkill, deleteSkill, installFromLibrary, restoreVersion, updateFromLibrary, updateSkill, type SkillError } from "@/server/ai/skills-admin"
import type { Db } from "@/server/db"
import type { AudioMode } from "@/server/ai/settings"
import type { Schedule } from "@/server/ai/schedule"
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
  field?: "model" | "metaModel" | "fallbackModel" | "knowledge" | "monthlyBudgetUsd" | "maxReplies" | "whatsappNumber" | "schedule"
}

const MODEL_RE = /^[\w.-]+\/[\w.:~-]+$/
const text = (form: FormData, k: string, max: number) => String(form.get(k) ?? "").trim().slice(0, max)

/** The agent's id if it is this user's; throws otherwise (a stale page or a forged call). */
async function agentOf(db: Db, userId: string, agentId: string): Promise<string> {
  const id = await ownAgent(db, userId, String(agentId ?? ""))
  if (!id) throw new Error("agent not found")
  return id
}

/** Shared by all agents: model, fallback, monthly limit and privacy. */
export async function saveModel(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const model = text(form, "model", 120) || DEFAULT_MODEL
  const fallbackModel = text(form, "fallbackModel", 120)
  const metaModel = text(form, "metaModel", 120) || META_DEFAULT_MODEL
  if (!isMetaModel(metaModel)) return { error: t.errModelUnknown, field: "metaModel" }
  const budget = Number(String(form.get("monthlyBudgetUsd") ?? "").replace(",", "."))

  if (model && !MODEL_RE.test(model)) return { error: t.errModel, field: "model" }
  // the fallback may come from either provider: a Muse model, or an OpenRouter id
  const fallbackIsMeta = isMetaModel(fallbackModel)
  if (fallbackModel && !fallbackIsMeta && !MODEL_RE.test(fallbackModel)) return { error: t.errModel, field: "fallbackModel" }
  // checks the ids against OpenRouter's list; if the list cannot be read, it trusts the format
  const known = await listModels()
  if (known.length) {
    const ids = new Set([...known.map((m) => m.id), FREE_ROUTER])
    if (model && !ids.has(model)) return { error: t.errModelUnknown, field: "model" }
    if (fallbackModel && !fallbackIsMeta && !ids.has(fallbackModel)) return { error: t.errModelUnknown, field: "fallbackModel" }
  }
  if (!Number.isFinite(budget) || budget < 0 || budget > 1000) return { error: t.errBudget, field: "monthlyBudgetUsd" }

  const db = await getDb()
  // the provider is chosen in its own form; here only the Meta model (kept as saved) is updated
  const [saved] = await db.query<{ provider: string }>(`select provider from ai_settings where user_id = $1`, [user.id])
  await saveProvider(db, user.id, { provider: cleanProvider(saved?.provider), metaModel })
  await saveModelSettings(db, user.id, {
    model,
    fallbackModel,
    monthlyBudgetUsd: Math.round(budget * 100) / 100,
    privacyStrict: form.get("privacyStrict") === "on",
  })
  refresh()
  return { ok: true }
}

/** Chooses the provider that answers: OpenRouter or Meta. */
export async function saveProviderChoice(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const user = await requireUser()
  const db = await getDb()
  const [saved] = await db.query<{ meta_model: string }>(`select meta_model from ai_settings where user_id = $1`, [user.id])
  await saveProvider(db, user.id, { provider: cleanProvider(form.get("provider")), metaModel: saved?.meta_model })
  refresh()
  return { ok: true }
}

/** What one agent knows and how it talks. */
export async function saveAgent(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const knowledge = String(form.get("knowledge") ?? "").trim()
  const maxReplies = Number(form.get("maxReplies"))
  if (knowledge.length > MAX_KNOWLEDGE) return { error: fmt(t.errKnowledgeLong, { n: MAX_KNOWLEDGE }), field: "knowledge" }
  if (!Number.isInteger(maxReplies) || maxReplies < 0 || maxReplies > 50) return { error: t.errMaxReplies, field: "maxReplies" }
  const whatsappNumber = cleanWhatsappNumber(text(form, "whatsappNumber", 40))
  if (whatsappNumber && !validWhatsappNumber(whatsappNumber)) return { error: t.errWhatsapp, field: "whatsappNumber" }

  const db = await getDb()
  const agentId = await ownAgent(db, user.id, String(form.get("agentId") ?? ""))
  if (!agentId) return { error: t.agentNotFound }
  await saveAgentSettings(db, user.id, agentId, {
    knowledge,
    assistantName: text(form, "assistantName", 60),
    businessName: text(form, "businessName", 120),
    tone: text(form, "tone", 1000),
    handoffMessage: text(form, "handoffMessage", 500),
    maxReplies,
    fillContacts: form.get("fillContacts") === "on",
    whatsappNumber,
    whatsappButton: text(form, "whatsappButton", 20),
    whatsappMessage: text(form, "whatsappMessage", 500),
  })
  refresh()
  return { ok: true }
}

/** Follow-up, voice messages and office hours of one agent. */
export async function saveAgentBehavior(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const mode = String(form.get("scheduleMode") ?? "always") as Schedule["mode"]
  const schedule: Schedule = {
    mode: ["always", "outside", "inside"].includes(mode) ? mode : "always",
    days: form.getAll("days").map(Number),
    start: text(form, "start", 5),
    end: text(form, "end", 5),
  }
  if (schedule.mode !== "always" && (!schedule.days.length || !schedule.start || schedule.start === schedule.end)) {
    return { error: t.errSchedule, field: "schedule" }
  }
  const db = await getDb()
  const ok = await saveBehavior(db, user.id, String(form.get("agentId") ?? ""), {
    followupEnabled: form.get("followupEnabled") === "on",
    followupHours: Number(form.get("followupHours")) || 4,
    followupMax: Number(form.get("followupMax")) || 1,
    followupInstruction: text(form, "followupInstruction", 1000),
    audioMode: String(form.get("audioMode") ?? "transcribe") as AudioMode,
    schedule,
    learningMode: cleanLearningMode(form.get("learningMode")),
  })
  if (!ok) return { error: t.agentNotFound }
  refresh()
  return { ok: true }
}

export type KeyState = { ok?: boolean; error?: string }

export async function saveKey(_prev: KeyState, form: FormData): Promise<KeyState> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const key = String(form.get("apiKey") ?? "").trim()
  const provider = cleanProvider(form.get("provider"))
  if (!key) return { error: t.errKeyEmpty }
  if (provider === "meta") {
    if (!validMetaKey(key)) return { error: t.errMetaKeyFormat }
  } else if (!/^sk-or-[\w-]{10,200}$/.test(key)) return { error: t.errKeyFormat }
  await saveApiKey(await getDb(), user.id, key, await secrets.tokenEncKey(), provider)
  refresh()
  return { ok: true }
}

export async function removeKey(provider: Provider = "openrouter"): Promise<void> {
  const user = await requireUser()
  const db = await getDb()
  await saveApiKey(db, user.id, "", await secrets.tokenEncKey(), cleanProvider(provider))
  if (!(await getAiSettings(db, user.id)).hasKey) await disableAllAgents(db, user.id)
  refresh()
}

export type ToggleResult = { ok: true } | { ok: false; error: string }

export async function toggleAi(agentId: string, enabled: boolean): Promise<ToggleResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const db = await getDb()
  const id = await agentOf(db, user.id, agentId)
  if (enabled) {
    const s = await getAiSettings(db, user.id, id)
    if (!s.hasKey) return { ok: false, error: t.needKey }
    if (!s.model) return { ok: false, error: t.needModel }
  }
  await setAiEnabled(db, user.id, enabled, id)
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
export async function simulate(agentId: string, history: SimMessage[], message: string, as: InboundKind = "text"): Promise<SimResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const kind: InboundKind = as === "story_reply" || as === "story_mention" ? as : "text"
  const body = message.trim().slice(0, 1000)
  if (!body && kind !== "story_mention") return { kind: "error", error: t.simPlaceholder }
  const db = await getDb()
  const agent = await agentOf(db, user.id, agentId)
  const trigger = pickTrigger(await listTriggers(db, user.id, agent), kind, body)
  const items: HistoryItem[] = history.slice(-30).map((h) => ({
    direction: h.direction === "out" ? "out" : "in",
    text: String(h.text ?? "").slice(0, 2000),
    byAi: h.direction === "out",
  }))
  try {
    const r = await runTurn(
      { db: await getDb(), ai: httpAi({ appUrl: env.publicUrl() }), encKey: await secrets.tokenEncKey() },
      {
        userId: user.id,
        agentId: agent,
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
      const s = await getAiSettings(db, user.id, agent)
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
export async function importKnowledge(agentId: string, url: string, useInstagram: boolean): Promise<ImportResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const db = await getDb()
  const agent = await agentOf(db, user.id, agentId)
  const encKey = await secrets.tokenEncKey()
  const s = await getAiSettings(db, user.id, agent)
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
      parts.push(await readInstagram(db, user.id, encKey, { apiVersion: env.apiVersion(), agentId: agent }))
      used.push(t.importFromInstagram)
    }
    const draft = await draftKnowledge(
      { db, ai: httpAi({ appUrl: env.publicUrl() }) },
      {
        userId: user.id,
        agentId: agent,
        apiKey,
        keys: await getAiKeys(db, user.id, encKey),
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

export async function saveLesson(
  agentId: string,
  input: { kind: Lesson["kind"]; question?: string; answer: string; source?: "manual" | "simulator" },
): Promise<LessonResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const kind = input.kind === "rule" ? "rule" : "example"
  if (!input.answer?.trim()) return { ok: false, error: t.lessonEmpty }
  if (kind === "example" && !input.question?.trim()) return { ok: false, error: t.lessonNeedQuestion }
  const db = await getDb()
  const agent = await agentOf(db, user.id, agentId)
  await addLesson(db, user.id, { kind, question: input.question, answer: input.answer, source: input.source === "simulator" ? "simulator" : "manual" }, agent)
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

/** Undo of a lesson the AI learned by itself: off, and never learned again. */
export async function undoAutoLesson(id: string): Promise<LessonResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const ok = await undoLesson(await getDb(), user.id, id)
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

export async function createKeywordTrigger(agentId: string, f: TriggerForm): Promise<TriggerResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const error = checkTrigger(f, t, { keywords: true, instruction: true })
  if (error) return { ok: false, error }
  const db = await getDb()
  const agent = await agentOf(db, user.id, agentId)
  if ((await listTriggers(db, user.id, agent)).filter((x) => x.kind === "keyword").length >= MAX_TRIGGERS) {
    return { ok: false, error: fmt(t.errTrigMax, { n: MAX_TRIGGERS }) }
  }
  await addKeywordTrigger(db, user.id, { ...f, keywords: splitWords(f.keywords ?? "") }, agent)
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

export async function saveStory(agentId: string, kind: "story_reply" | "story_mention", f: TriggerForm & { enabled: boolean }): Promise<TriggerResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  if (kind !== "story_reply" && kind !== "story_mention") return { ok: false, error: t.errTrigNotFound }
  // a mention has no text: without an instruction the AI would not know what to say
  const error = checkTrigger(f, t, { keywords: false, instruction: kind === "story_mention" && f.enabled })
  if (error) return { ok: false, error }
  const db = await getDb()
  await saveStoryTrigger(
    db,
    user.id,
    kind,
    { instruction: f.instruction, linkTitle: f.linkTitle, linkUrl: f.linkUrl, enabled: Boolean(f.enabled) },
    await agentOf(db, user.id, agentId),
  )
  refresh()
  return { ok: true }
}

export async function changeAnswerAll(agentId: string, answerAll: boolean): Promise<void> {
  const user = await requireUser()
  const db = await getDb()
  await setAnswerAll(db, user.id, answerAll, await agentOf(db, user.id, agentId))
  refresh()
}

// ─── agents ──────────────────────────────────────────────────────────────

export type AgentResult = { ok: true; id?: string } | { ok: false; error: string }

export async function newAgent(name: string, copyFrom: string | null): Promise<AgentResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const clean = cleanAgentName(String(name ?? ""))
  if (!clean) return { ok: false, error: t.agentNameEmpty }
  const db = await getDb()
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from ai_agents where user_id = $1`, [user.id])
  if (n >= MAX_AGENTS) return { ok: false, error: fmt(t.agentMax, { n: MAX_AGENTS }) }
  const id = await createAgent(db, user.id, clean, copyFrom || null)
  refresh()
  return { ok: true, id }
}

export async function changeAgentName(agentId: string, name: string): Promise<AgentResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const clean = cleanAgentName(String(name ?? ""))
  if (!clean) return { ok: false, error: t.agentNameEmpty }
  const ok = await renameAgent(await getDb(), user.id, String(agentId), clean)
  refresh()
  return ok ? { ok: true } : { ok: false, error: t.agentNotFound }
}

export async function removeAgent(agentId: string): Promise<AgentResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const r = await deleteAgent(await getDb(), user.id, String(agentId))
  refresh()
  if (r === "last") return { ok: false, error: t.agentLast }
  if (r === "not_found") return { ok: false, error: t.agentNotFound }
  return { ok: true }
}

/** Which agent answers an account; null = no AI in that account. */
export async function assignAccount(accountId: string, agentId: string | null): Promise<AgentResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const ok = await setAccountAgent(await getDb(), user.id, String(accountId), agentId ? String(agentId) : null)
  refresh()
  return ok ? { ok: true } : { ok: false, error: t.agentNotFound }
}

export async function changeAnswerComments(agentId: string, on: boolean): Promise<void> {
  const user = await requireUser()
  const db = await getDb()
  await setAnswerComments(db, user.id, on, await agentOf(db, user.id, agentId))
  refresh()
}

// ---- skills of an agent (see src/server/ai/skills-admin.ts)

export type SkillActionResult = { ok: true } | { ok: false; error: string }

const SKILL_ERRORS = {
  name: "skillErrName",
  description: "skillErrDescription",
  body: "skillErrBody",
  rules: "skillErrRules",
  exists: "skillErrExists",
  limit: "skillErrLimit",
  not_found: "skillErrNotFound",
  version: "skillErrNotFound",
} as const satisfies Record<SkillError, string>

async function skillResult(r: { ok: true } | { ok: false; error: SkillError }): Promise<SkillActionResult> {
  const t = (await getActionT()).t.ai
  refresh()
  return r.ok ? { ok: true } : { ok: false, error: t[SKILL_ERRORS[r.error]] }
}

export async function addSkill(agentId: string, v: { name: string; description: string; body: string }): Promise<SkillActionResult> {
  const user = await requireUser()
  const db = await getDb()
  return skillResult(await createSkill(db, await agentOf(db, user.id, agentId), v))
}

export async function editSkill(agentId: string, id: string, patch: { description?: string; body?: string; enabled?: boolean }): Promise<SkillActionResult> {
  const user = await requireUser()
  const db = await getDb()
  return skillResult(await updateSkill(db, await agentOf(db, user.id, agentId), id, patch))
}

export async function removeSkill(agentId: string, id: string): Promise<SkillActionResult> {
  const user = await requireUser()
  const db = await getDb()
  const ok = await deleteSkill(db, await agentOf(db, user.id, agentId), id)
  return skillResult(ok ? { ok: true } : { ok: false, error: "not_found" })
}

export async function restoreSkill(agentId: string, id: string, version: number): Promise<SkillActionResult> {
  const user = await requireUser()
  const db = await getDb()
  return skillResult(await restoreVersion(db, await agentOf(db, user.id, agentId), id, Number(version)))
}

export async function installLibrarySkill(agentId: string, libraryName: string): Promise<SkillActionResult> {
  const user = await requireUser()
  const db = await getDb()
  return skillResult(await installFromLibrary(db, await agentOf(db, user.id, agentId), String(libraryName)))
}

export async function updateSkillFromLibrary(agentId: string, id: string): Promise<SkillActionResult> {
  const user = await requireUser()
  const db = await getDb()
  return skillResult(await updateFromLibrary(db, await agentOf(db, user.id, agentId), id))
}
