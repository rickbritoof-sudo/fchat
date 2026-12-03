// AI assistant configuration and spending. The OpenRouter key is stored encrypted,
// like the Meta tokens; OPENROUTER_API_KEY in Vercel takes precedence if set.

import type { Db } from "../db"
import { decrypt, encrypt } from "../crypto"

export type AiSettings = {
  enabled: boolean
  model: string
  fallbackModel: string
  hasKey: boolean
  keyFromEnv: boolean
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
}

export const DEFAULT_MODEL = "openrouter/free"

export const DEFAULT_HANDOFF_MESSAGE = "Vou chamar alguém da nossa equipe para te ajudar. Já já te respondem por aqui! 😊"

const envKey = () => process.env.OPENROUTER_API_KEY?.trim() || undefined

type Row = {
  enabled: boolean
  model: string
  fallback_model: string
  api_key_enc: Uint8Array | null
  assistant_name: string
  business_name: string
  knowledge: string
  tone: string
  handoff_message: string
  monthly_budget_usd: string | number
  max_replies: number
  privacy_strict: boolean
  fill_contacts: boolean
  whatsapp_number: string
  whatsapp_button: string
  whatsapp_message: string
  answer_all?: boolean
}

export async function getAiSettings(db: Db, userId: string): Promise<AiSettings> {
  const [r] = await db.query<Row>(`select * from ai_settings where user_id = $1`, [userId])
  return {
    enabled: r?.enabled ?? false,
    model: r ? r.model : DEFAULT_MODEL,
    fallbackModel: r?.fallback_model ?? "",
    hasKey: !!envKey() || !!r?.api_key_enc,
    keyFromEnv: !!envKey(),
    assistantName: r?.assistant_name ?? "",
    businessName: r?.business_name ?? "",
    knowledge: r?.knowledge ?? "",
    tone: r?.tone ?? "",
    handoffMessage: r?.handoff_message ?? "",
    monthlyBudgetUsd: Number(r?.monthly_budget_usd ?? 10),
    maxReplies: r?.max_replies ?? 10,
    privacyStrict: r?.privacy_strict ?? true,
    fillContacts: r?.fill_contacts ?? true,
    whatsappNumber: r?.whatsapp_number ?? "",
    whatsappButton: r?.whatsapp_button ?? "",
    whatsappMessage: r?.whatsapp_message ?? "",
    answerAll: r?.answer_all ?? true,
  }
}

export type AiSettingsInput = Omit<AiSettings, "hasKey" | "keyFromEnv" | "enabled" | "answerAll" | "fillContacts" | "whatsappNumber" | "whatsappButton" | "whatsappMessage"> &
  Partial<Pick<AiSettings, "fillContacts" | "whatsappNumber" | "whatsappButton" | "whatsappMessage">>

export async function saveAiSettings(db: Db, userId: string, s: AiSettingsInput) {
  await db.query(
    `insert into ai_settings (user_id, model, fallback_model, assistant_name, business_name, knowledge, tone,
                              handoff_message, monthly_budget_usd, max_replies, privacy_strict,
                              fill_contacts, whatsapp_number, whatsapp_button, whatsapp_message)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
     on conflict (user_id) do update set
       model = excluded.model, fallback_model = excluded.fallback_model,
       assistant_name = excluded.assistant_name, business_name = excluded.business_name,
       knowledge = excluded.knowledge, tone = excluded.tone, handoff_message = excluded.handoff_message,
       monthly_budget_usd = excluded.monthly_budget_usd, max_replies = excluded.max_replies,
       privacy_strict = excluded.privacy_strict, fill_contacts = excluded.fill_contacts,
       whatsapp_number = excluded.whatsapp_number, whatsapp_button = excluded.whatsapp_button,
       whatsapp_message = excluded.whatsapp_message`,
    [
      userId, s.model, s.fallbackModel, s.assistantName, s.businessName, s.knowledge, s.tone, s.handoffMessage,
      s.monthlyBudgetUsd, s.maxReplies, s.privacyStrict,
      s.fillContacts ?? true, (s.whatsappNumber ?? "").replace(/\D/g, ""), s.whatsappButton ?? "", s.whatsappMessage ?? "",
    ],
  )
}

export async function setAiEnabled(db: Db, userId: string, enabled: boolean) {
  await db.query(
    `insert into ai_settings (user_id, enabled) values ($1, $2)
     on conflict (user_id) do update set enabled = excluded.enabled`,
    [userId, enabled],
  )
}

export async function setAnswerAll(db: Db, userId: string, answerAll: boolean) {
  await db.query(
    `insert into ai_settings (user_id, answer_all) values ($1, $2)
     on conflict (user_id) do update set answer_all = excluded.answer_all`,
    [userId, answerAll],
  )
}

/** Saves the key encrypted; an empty string removes it. */
export async function saveApiKey(db: Db, userId: string, key: string, encKey: string) {
  const enc = key ? encrypt(key, encKey) : null
  await db.query(
    `insert into ai_settings (user_id, api_key_enc) values ($1, $2)
     on conflict (user_id) do update set api_key_enc = excluded.api_key_enc`,
    [userId, enc],
  )
}

export async function getApiKey(db: Db, userId: string, encKey: string): Promise<string | null> {
  const fromEnv = envKey()
  if (fromEnv) return fromEnv
  const [r] = await db.query<{ api_key_enc: Uint8Array | null }>(`select api_key_enc from ai_settings where user_id = $1`, [userId])
  return r?.api_key_enc ? decrypt(r.api_key_enc, encKey) : null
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
  u: { userId: string; contactId?: string | null; source: "dm" | "simulator" | "import"; model: string; promptTokens: number; completionTokens: number; costUsd: number },
) {
  await db.query(
    `insert into ai_usage (user_id, contact_id, source, model, prompt_tokens, completion_tokens, cost_usd)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [u.userId, u.contactId ?? null, u.source, u.model, u.promptTokens, u.completionTokens, u.costUsd],
  )
}
