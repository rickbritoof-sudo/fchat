// Meta Model API (Muse): second LLM provider, next to OpenRouter.
// Chat Completions API, OpenAI-compatible, at https://api.meta.ai/v1. The answer carries
// token counts but NOT the cost, so the cost is computed here from the Standard price table.
// The cheaper "Contributor" tier (it trains on the content) is deliberately not offered.

import { AiError, type AiClient, type ChatResult } from "./openrouter"

export type MetaModel = {
  id: string
  name: string
  /** US$ per million tokens (Standard tier). */
  inPerM: number
  outPerM: number
  /** US$ per million cached input tokens, when the table has one. */
  cachedPerM?: number
  preview?: boolean
}

/** Standard prices, 2026-12-05 (dev.meta.ai). Context: 1,048,576 tokens in all of them. */
export const META_MODELS: readonly MetaModel[] = [
  { id: "muse-spark-1.3", name: "Muse Spark 1.3", inPerM: 1.25, outPerM: 4.25, cachedPerM: 0.15 },
  { id: "muse-ember-1.0", name: "Muse Ember 1.0", inPerM: 0.1, outPerM: 0.5 },
  { id: "muse-wonder-1.0", name: "Muse Wonder 1.0", inPerM: 4, outPerM: 20, preview: true },
] as const

export const META_DEFAULT_MODEL = "muse-spark-1.3"

export const isMetaModel = (id: string) => META_MODELS.some((m) => m.id === id)

/** Keys look like LLM_<id>_<secret>. */
export const META_KEY_RE = /^LLM_[A-Za-z0-9]+_[\w-]{8,300}$/
export const validMetaKey = (key: string) => META_KEY_RE.test(key)

/** Muse always reasons, and reasoning tokens are billed as output: the limit must be generous. */
export const META_MIN_OUTPUT_TOKENS = 2000

/** META_MODEL_API_BASE_URL only for tests; normally empty. */
const base = () => (process.env.META_MODEL_API_BASE_URL?.trim() || "https://api.meta.ai/v1").replace(/\/$/, "")

/** Cost in US dollars of one call, from the price table. 0 for a model that is not in it. */
export function metaCostUsd(model: string, promptTokens: number, completionTokens: number, cachedTokens = 0): number {
  const m = META_MODELS.find((x) => x.id === model)
  if (!m) return 0
  const cached = m.cachedPerM !== undefined ? Math.min(Math.max(cachedTokens, 0), promptTokens) : 0
  const fresh = promptTokens - cached
  return (fresh * m.inPerM + cached * (m.cachedPerM ?? 0) + completionTokens * m.outPerM) / 1e6
}

export function httpMeta(opts: { fetchImpl?: typeof fetch } = {}): AiClient {
  const fetchImpl = opts.fetchImpl ?? fetch
  return {
    async chat({ apiKey, models, messages, maxTokens = 600 }) {
      const list = models.map((m) => m.trim()).filter(Boolean)
      if (!list.length) throw new AiError("no model", 400)
      // a wrong key never reaches the network
      if (!validMetaKey(apiKey)) throw new AiError("invalid Meta Model API key", 401)
      let last: AiError | undefined
      // one more try on 5xx or empty answer; other errors (401, 402, 403, 4xx) end here
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          return await once(list[0])
        } catch (e) {
          if (!(e instanceof AiError) || !e.retryable) throw e
          last = e
        }
      }
      throw last!

      async function once(model: string): Promise<ChatResult> {
        const res = await fetchImpl(`${base()}/chat/completions`, {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
          body: JSON.stringify({ model, messages, max_tokens: Math.max(maxTokens, META_MIN_OUTPUT_TOKENS) }),
          signal: AbortSignal.timeout(60_000),
        })
        const json = (await res.json().catch(() => ({}))) as {
          model?: string
          choices?: { message?: { content?: string | null } }[]
          usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } }
          error?: { message?: string; code?: number | string }
        }
        if (!res.ok || json.error) throw new AiError(json.error?.message ?? `HTTP ${res.status}`, res.ok ? 502 : res.status, json.error?.code)
        const text = json.choices?.[0]?.message?.content?.trim() ?? ""
        if (!text) throw new AiError("empty answer", 502)
        const used = json.model && isMetaModel(json.model) ? json.model : model
        const promptTokens = json.usage?.prompt_tokens ?? 0
        const completionTokens = json.usage?.completion_tokens ?? 0
        return {
          text,
          model: used,
          promptTokens,
          completionTokens,
          costUsd: metaCostUsd(used, promptTokens, completionTokens, json.usage?.prompt_tokens_details?.cached_tokens ?? 0),
        }
      }
    },
  }
}
