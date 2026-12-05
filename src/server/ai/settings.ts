// AI assistant configuration and spending. The OpenRouter key is stored encrypted,
// like the Meta tokens; OPENROUTER_API_KEY in Vercel takes precedence if set.

import type { Db } from "../db"
import { decrypt, encrypt } from "../crypto"
import { ownAgent } from "./agents"
import { cleanSchedule, type Schedule } from "./schedule"
import { cleanLearningMode, type LearningMode } from "./guardrails"
import { cleanProvider, type AiKeys, type Provider } from "./client"
import { isMetaModel, META_DEFAULT_MODEL } from "./meta"

export type AiSettings = {
  enabled: boolean
  /** Which provider answers. */
  provider: Provider
  /** The main model actually used: the Meta model when provider is meta, else the OpenRouter one. */
  model: string
  /** The OpenRouter model and the Meta model as saved (the form needs both). */
  openrouterModel: string
  metaModel: string
  fallbackModel: string
  /** Key of the selected provider. */
  hasKey: boolean
  keyFromEnv: boolean
  hasOpenrouterKey: boolean
  openrouterKeyFromEnv: boolean
  hasMetaKey: boolean
  metaKeyFromEnv: boolean
  assistantName: string
  businessName: string
  knowledge: string
  tone: string
  handoffMessage: string
  monthlyBudgetUsd: number
  maxReplies: number
  /** Only providers that do not store the conversations. */
  privacyStrict: boolean
  /** After each answer, save the name, phone, interest and tags found in the conversation. */
  fillContacts: boolean
  /** Clinic's WhatsApp, digits with country code. Empty = no WhatsApp button. */
  whatsappNumber: string
  /** Text of the button. Empty = default. */
  whatsappButton: string
  /** What the person sends to the clinic. {nome} {interesse} {resumo} {telefone}. Empty = default. */
  whatsappMessage: string
  /** true = the AI answers every DM; false = only the ones that fire a trigger (and the rest of that conversation). */
  answerAll: boolean
  /** Answer in public any comment no automation took. */
  answerComments: boolean
  /** Follow-up before the 24 h window closes. */
  followupEnabled: boolean
  followupHours: number
  followupMax: number
  followupInstruction: string
  /** What to do with a voice message. */
  audioMode: AudioMode
  /** When the AI answers. */
  schedule: Schedule
  /** How much the AI may learn by itself (see learning.ts). */
  learningMode: LearningMode
}

export type AudioMode = "transcribe" | "ask_text" | "team"

export const DEFAULT_MODEL = "openrouter/free"

export const DEFAULT_HANDOFF_MESSAGE = "Vou chamar alguém da nossa equipe para te ajudar. Já já te respondem por aqui! 😊"

const envKey = () => process.env.OPENROUTER_API_KEY?.trim() || undefined
/** MODEL_API_KEY is the name Meta's own examples use. */
const envMetaKey = () => process.env.MODEL_API_KEY?.trim() || undefined

type GlobalRow = {
  model: string
  fallback_model: string
  api_key_enc: Uint8Array | null
  provider: string
  meta_model: string
  meta_api_key_enc: Uint8Array | null
  monthly_budget_usd: string | number
  privacy_strict: boolean
}

type AgentRow = {
  enabled: boolean
  assistant_name: string
  business_name: string
  knowledge: string
  tone: string
  handoff_message: string
  max_replies: number
  fill_contacts: boolean
  whatsapp_number: string
  whatsapp_button: string
  whatsapp_message: string
  answer_all: boolean
  answer_comments: boolean
  followup_enabled: boolean
  followup_hours: number
  followup_max: number
  followup_instruction: string
  audio_mode: AudioMode
  schedule: unknown
  learning_mode: LearningMode
}

/**
 * The settings an agent works with: the shared ones (key, model, limit, privacy) plus
 * the agent's own. Without `agentId` it is the user's first agent; with null (an account
 * with no agent) the AI is off.
 */
export async function getAiSettings(db: Db, userId: string, agentId?: string | null): Promise<AiSettings> {
  const id = await ownAgent(db, userId, agentId)
  const [[g], [r]] = await Promise.all([
    db.query<GlobalRow>(`select model, fallback_model, api_key_enc, provider, meta_model, meta_api_key_enc, monthly_budget_usd, privacy_strict from ai_settings where user_id = $1`, [userId]),
    id ? db.query<AgentRow>(`select * from ai_agents where id = $1`, [id]) : Promise.resolve([] as AgentRow[]),
  ])
  const provider = cleanProvider(g?.provider)
  const openrouterModel = g ? g.model : DEFAULT_MODEL
  const metaModel = g?.meta_model && isMetaModel(g.meta_model) ? g.meta_model : META_DEFAULT_MODEL
  const hasOpenrouterKey = !!envKey() || !!g?.api_key_enc
  const hasMetaKey = !!envMetaKey() || !!g?.meta_api_key_enc
  return {
    enabled: r?.enabled ?? false,
    provider,
    model: provider === "meta" ? metaModel : openrouterModel,
    openrouterModel,
    metaModel,
    fallbackModel: g?.fallback_model ?? "",
    hasKey: provider === "meta" ? hasMetaKey : hasOpenrouterKey,
    keyFromEnv: provider === "meta" ? !!envMetaKey() : !!envKey(),
    hasOpenrouterKey,
    openrouterKeyFromEnv: !!envKey(),
    hasMetaKey,
    metaKeyFromEnv: !!envMetaKey(),
    assistantName: r?.assistant_name ?? "",
    businessName: r?.business_name ?? "",
    knowledge: r?.knowledge ?? "",
    tone: r?.tone ?? "",
    handoffMessage: r?.handoff_message ?? "",
    monthlyBudgetUsd: Number(g?.monthly_budget_usd ?? 10),
    maxReplies: r?.max_replies ?? 10,
    privacyStrict: g?.privacy_strict ?? true,
    fillContacts: r?.fill_contacts ?? true,
    whatsappNumber: r?.whatsapp_number ?? "",
    whatsappButton: r?.whatsapp_button ?? "",
    whatsappMessage: r?.whatsapp_message ?? "",
    answerAll: r?.answer_all ?? true,
    answerComments: r?.answer_comments ?? false,
    followupEnabled: r?.followup_enabled ?? false,
    followupHours: r?.followup_hours ?? 4,
    followupMax: r?.followup_max ?? 2,
    followupInstruction: r?.followup_instruction ?? "",
    audioMode: r?.audio_mode ?? "transcribe",
    schedule: cleanSchedule(r?.schedule),
    learningMode: cleanLearningMode(r?.learning_mode),
  }
}

/** Shared by all agents: model, fallback, monthly limit and privacy. */
export type ModelSettingsInput = Pick<AiSettings, "model" | "fallbackModel" | "monthlyBudgetUsd" | "privacyStrict">

export async function saveModelSettings(db: Db, userId: string, s: ModelSettingsInput) {
  await db.query(
    `insert into ai_settings (user_id, model, fallback_model, monthly_budget_usd, privacy_strict) values ($1, $2, $3, $4, $5)
     on conflict (user_id) do update set model = excluded.model, fallback_model = excluded.fallback_model,
       monthly_budget_usd = excluded.monthly_budget_usd, privacy_strict = excluded.privacy_strict`,
    [userId, s.model, s.fallbackModel, s.monthlyBudgetUsd, s.privacyStrict],
  )
}

/** What each agent has of its own. */
export type AgentSettingsInput = Pick<AiSettings, "assistantName" | "businessName" | "knowledge" | "tone" | "handoffMessage" | "maxReplies"> &
  Partial<Pick<AiSettings, "fillContacts" | "whatsappNumber" | "whatsappButton" | "whatsappMessage">>

/** Saves an agent's own settings; false if the agent is not this user's. */
export async function saveAgentSettings(db: Db, userId: string, agentId: string | undefined, s: AgentSettingsInput): Promise<boolean> {
  const id = await ownAgent(db, userId, agentId)
  if (!id) return false
  await db.query(
    `update ai_agents set assistant_name = $2, business_name = $3, knowledge = $4, tone = $5, handoff_message = $6,
       max_replies = $7, fill_contacts = $8, whatsapp_number = $9, whatsapp_button = $10, whatsapp_message = $11
     where id = $1`,
    [
      id, s.assistantName, s.businessName, s.knowledge, s.tone, s.handoffMessage, s.maxReplies,
      s.fillContacts ?? true, (s.whatsappNumber ?? "").replace(/\D/g, ""), s.whatsappButton ?? "", s.whatsappMessage ?? "",
    ],
  )
  return true
}

export type AiSettingsInput = ModelSettingsInput & AgentSettingsInput

/** Both at once: the shared settings and the agent's (the first agent when none is given). */
export async function saveAiSettings(db: Db, userId: string, s: AiSettingsInput, agentId?: string) {
  await saveModelSettings(db, userId, s)
  await saveAgentSettings(db, userId, agentId, s)
}

export async function setAiEnabled(db: Db, userId: string, enabled: boolean, agentId?: string): Promise<boolean> {
  const id = await ownAgent(db, userId, agentId)
  if (!id) return false
  await db.query(`update ai_agents set enabled = $2 where id = $1`, [id, enabled])
  return true
}

/** Turns off every agent (when the key is removed). */
export async function disableAllAgents(db: Db, userId: string) {
  await db.query(`update ai_agents set enabled = false where user_id = $1`, [userId])
}

export async function setAnswerAll(db: Db, userId: string, answerAll: boolean, agentId?: string): Promise<boolean> {
  const id = await ownAgent(db, userId, agentId)
  if (!id) return false
  await db.query(`update ai_agents set answer_all = $2 where id = $1`, [id, answerAll])
  return true
}

export async function setAnswerComments(db: Db, userId: string, on: boolean, agentId?: string): Promise<boolean> {
  const id = await ownAgent(db, userId, agentId)
  if (!id) return false
  await db.query(`update ai_agents set answer_comments = $2 where id = $1`, [id, on])
  return true
}

/** Chooses the provider and the Meta model. Does not touch the OpenRouter settings. */
export async function saveProvider(db: Db, userId: string, p: { provider: Provider; metaModel?: string }) {
  const metaModel = p.metaModel && isMetaModel(p.metaModel) ? p.metaModel : META_DEFAULT_MODEL
  await db.query(
    `insert into ai_settings (user_id, provider, meta_model) values ($1, $2, $3)
     on conflict (user_id) do update set provider = excluded.provider, meta_model = excluded.meta_model`,
    [userId, cleanProvider(p.provider), metaModel],
  )
}

/** Saves the key of a provider encrypted; an empty string removes it. Default provider: OpenRouter. */
export async function saveApiKey(db: Db, userId: string, key: string, encKey: string, provider: Provider = "openrouter") {
  const enc = key ? encrypt(key, encKey) : null
  const col = provider === "meta" ? "meta_api_key_enc" : "api_key_enc"
  await db.query(
    `insert into ai_settings (user_id, ${col}) values ($1, $2)
     on conflict (user_id) do update set ${col} = excluded.${col}`,
    [userId, enc],
  )
}

/** The key of a provider (the environment wins over the saved one). Default: the selected provider. */
export async function getApiKey(db: Db, userId: string, encKey: string, provider?: Provider): Promise<string | null> {
  const [r] = await db.query<{ provider: string; api_key_enc: Uint8Array | null; meta_api_key_enc: Uint8Array | null }>(
    `select provider, api_key_enc, meta_api_key_enc from ai_settings where user_id = $1`,
    [userId],
  )
  const p = provider ?? cleanProvider(r?.provider)
  const fromEnv = p === "meta" ? envMetaKey() : envKey()
  if (fromEnv) return fromEnv
  const enc = p === "meta" ? r?.meta_api_key_enc : r?.api_key_enc
  return enc ? decrypt(enc, encKey) : null
}

/** Every key there is, by provider: the selected one is the main key, the other serves a fallback model. */
export async function getAiKeys(db: Db, userId: string, encKey: string): Promise<AiKeys> {
  const [openrouter, meta] = await Promise.all([getApiKey(db, userId, encKey, "openrouter"), getApiKey(db, userId, encKey, "meta")])
  return { ...(openrouter ? { openrouter } : {}), ...(meta ? { meta } : {}) }
}

/** What the AI cost this calendar month (UTC), in US dollars. */
export async function monthSpend(db: Db, userId: string, now = new Date()): Promise<number> {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1))
  const [r] = await db.query<{ total: string | null }>(
    `select sum(cost_usd) total from ai_usage where user_id = $1 and created_at >= $2`,
    [userId, start],
  )
  return Number(r?.total ?? 0)
}

export async function recordUsage(
  db: Db,
  u: { userId: string; agentId?: string | null; contactId?: string | null; source: "dm" | "simulator" | "import" | "followup" | "audio" | "learning" | "comment"; model: string; promptTokens: number; completionTokens: number; costUsd: number },
) {
  await db.query(
    `insert into ai_usage (user_id, agent_id, contact_id, source, model, prompt_tokens, completion_tokens, cost_usd)
     values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [u.userId, u.agentId ?? null, u.contactId ?? null, u.source, u.model, u.promptTokens, u.completionTokens, u.costUsd],
  )
}

export type BehaviorInput = Pick<AiSettings, "followupEnabled" | "followupHours" | "followupMax" | "followupInstruction" | "audioMode" | "schedule"> &
  Partial<Pick<AiSettings, "learningMode">>

export const FOLLOWUP_HOURS = { min: 1, max: 20 }
export const FOLLOWUP_MAX = { min: 1, max: 5 }

/** Follow-up, voice messages and office hours of an agent; false if it is not this user's. */
export async function saveBehavior(db: Db, userId: string, agentId: string | undefined, b: BehaviorInput): Promise<boolean> {
  const id = await ownAgent(db, userId, agentId)
  if (!id) return false
  const clamp = (n: number, r: { min: number; max: number }) => Math.min(r.max, Math.max(r.min, Math.round(n)))
  await db.query(
    `update ai_agents set followup_enabled = $2, followup_hours = $3, followup_max = $4, followup_instruction = $5,
       audio_mode = $6, schedule = $7, learning_mode = coalesce($8, learning_mode) where id = $1`,
    [
      id,
      b.followupEnabled,
      clamp(b.followupHours, FOLLOWUP_HOURS),
      clamp(b.followupMax, FOLLOWUP_MAX),
      b.followupInstruction.trim().slice(0, 1000),
      ["transcribe", "ask_text", "team"].includes(b.audioMode) ? b.audioMode : "transcribe",
      JSON.stringify(cleanSchedule(b.schedule)),
      b.learningMode === undefined ? null : cleanLearningMode(b.learningMode),
    ],
  )
  return true
}
