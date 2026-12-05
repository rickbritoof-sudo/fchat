// OpenRouter client: one key gives access to models from many providers.
// Chat Completions API, OpenAI-compatible. The response always carries usage.cost
// (in credits, 1 credit = 1 US dollar), which feeds the monthly spending limit.

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string }

export type ChatResult = {
  text: string
  model: string
  promptTokens: number
  completionTokens: number
  costUsd: number
}

export class AiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number | string,
  ) {
    super(message)
  }
  /** 401 = invalid key; 402 = no credits left. Retrying does not help. */
  get permanent() {
    return this.status === 401 || this.status === 402 || this.status === 403
  }
  /** Empty answers and provider errors: worth one more try. Not 429, which only spends the daily quota. */
  get retryable() {
    return this.status >= 500
  }
}

export interface AiClient {
  chat(opts: {
    apiKey: string
    /** Keys by provider, for a fallback model of the other provider. Optional. */
    keys?: Partial<Record<"openrouter" | "meta", string>>
    models: string[]
    messages: ChatMessage[]
    maxTokens?: number
    privacy?: boolean
  }): Promise<ChatResult>
  /** Speech to text. Optional: without it voice messages are never transcribed (tests). */
  transcribe?(opts: { apiKey: string; model: string; data: string; format: string }): Promise<{ text: string; costUsd: number }>
}

/** Speech-to-text model. Paid (cents per hour of audio): it needs credits on the OpenRouter key. */
export const AUDIO_MODEL = "openai/whisper-large-v3"

export type ModelInfo = { id: string; name: string; promptPerM: number; completionPerM: number }

/** OPENROUTER_BASE_URL only for tests or a proxy; normally empty. */
const base = () => (process.env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1").replace(/\/$/, "")

export function httpOpenRouter(opts: { appUrl?: string; fetchImpl?: typeof fetch } = {}): AiClient {
  const fetchImpl = opts.fetchImpl ?? fetch
  return {
    async chat({ apiKey, models, messages, maxTokens = 600, privacy = true }) {
      const list = models.map((m) => m.trim()).filter(Boolean)
      if (!list.length) throw new AiError("no model", 400)
      // Free models sometimes come back empty (busy provider, or the whole budget spent
      // on reasoning). Try again, starting from the backup model when there is one;
      // openrouter/free picks another free model on each try.
      const tries = [list, list.length > 1 ? list.slice(1) : list, list]
      let last: AiError | undefined
      for (const attempt of tries) {
        try {
          return await once(attempt)
        } catch (e) {
          if (!(e instanceof AiError) || !e.retryable) throw e
          last = e
        }
      }
      throw last!

      async function once(list: string[]): Promise<ChatResult> {
        const res = await fetchImpl(`${base()}/chat/completions`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            ...(opts.appUrl ? { "HTTP-Referer": opts.appUrl } : {}),
            "X-Title": "Plugchat",
          },
          body: JSON.stringify({
            // the first one is the main model; the others are tried if it fails
            model: list[0],
            ...(list.length > 1 ? { models: list } : {}),
            messages,
            temperature: 0.3,
            // room for models that think before answering; the answer itself stays short
            max_tokens: Math.max(maxTokens, 1500),
            reasoning: { effort: "low", exclude: true },
            // patient messages: by default only providers that do not store or train on the data
            ...(privacy ? { provider: { data_collection: "deny" } } : {}),
          }),
          signal: AbortSignal.timeout(45_000),
        })
        const json = (await res.json().catch(() => ({}))) as {
          model?: string
          choices?: { message?: { content?: string | null } }[]
          usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number }
          error?: { message?: string; code?: number | string }
        }
        if (!res.ok || json.error) {
          throw new AiError(json.error?.message ?? `HTTP ${res.status}`, res.ok ? 502 : res.status, json.error?.code)
        }
        const text = json.choices?.[0]?.message?.content?.trim() ?? ""
        if (!text) throw new AiError(EMPTY_ANSWER, 502)
        return {
          text,
          model: json.model ?? list[0],
          promptTokens: json.usage?.prompt_tokens ?? 0,
          completionTokens: json.usage?.completion_tokens ?? 0,
          costUsd: Number(json.usage?.cost ?? 0) || 0,
        }
      }
    },
    async transcribe({ apiKey, model, data, format }) {
      const res = await fetchImpl(`${base()}/audio/transcriptions`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          ...(opts.appUrl ? { "HTTP-Referer": opts.appUrl } : {}),
          "X-Title": "Plugchat",
        },
        body: JSON.stringify({ model, input_audio: { data, format } }),
        signal: AbortSignal.timeout(60_000),
      })
      const json = (await res.json().catch(() => ({}))) as { text?: string; usage?: { cost?: number }; error?: { message?: string; code?: number | string } }
      if (!res.ok || json.error) throw new AiError(json.error?.message ?? `HTTP ${res.status}`, res.ok ? 502 : res.status, json.error?.code)
      return { text: (json.text ?? "").trim(), costUsd: Number(json.usage?.cost ?? 0) || 0 }
    },
  }
}

export const EMPTY_ANSWER = "empty answer"
/** The model answered nothing, even after trying again. */
export const isEmptyAnswer = (e: unknown) => e instanceof AiError && e.message === EMPTY_ANSWER

/** The free router: OpenRouter picks one of its free models for each request. */
export const FREE_ROUTER = "openrouter/free"

export const isFreeModel = (id: string) => id === FREE_ROUTER || id.endsWith(":free")

/** OpenRouter's answer when no provider of the model accepts the privacy filter. */
export const isPrivacyBlock = (e: unknown) => e instanceof AiError && /data policy|privacy|no endpoints found/i.test(e.message)

/** Public list of models with prices in US$ per million tokens. Empty if OpenRouter does not answer. */
export async function listModels(fetchImpl: typeof fetch = fetch): Promise<ModelInfo[]> {
  try {
    const res = await fetchImpl(`${base()}/models`, { signal: AbortSignal.timeout(10_000), next: { revalidate: 3600 } } as RequestInit)
    if (!res.ok) return []
    const json = (await res.json()) as { data?: { id: string; name?: string; pricing?: { prompt?: string; completion?: string } }[] }
    return (json.data ?? [])
      .map((m) => ({
        id: m.id,
        name: m.name ?? m.id,
        promptPerM: Number(m.pricing?.prompt ?? 0) * 1e6,
        completionPerM: Number(m.pricing?.completion ?? 0) * 1e6,
      }))
      .sort((a, b) => a.id.localeCompare(b.id))
  } catch {
    return []
  }
}
