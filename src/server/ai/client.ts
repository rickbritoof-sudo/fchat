// One AiClient for every code path: it picks OpenRouter or Meta from the model id.
// Muse models ("muse-…") go to the Meta Model API; everything else to OpenRouter.
// Which key goes with which provider is resolved in settings.ts (getAiKeys).

import { AiError, httpOpenRouter, type AiClient } from "./openrouter"
import { httpMeta, isMetaModel } from "./meta"

export type Provider = "openrouter" | "meta"
export const PROVIDERS: readonly Provider[] = ["openrouter", "meta"]
export const cleanProvider = (v: unknown): Provider => (v === "meta" ? "meta" : "openrouter")

export const providerOf = (model: string): Provider => (isMetaModel(model.trim()) ? "meta" : "openrouter")

export type AiKeys = Partial<Record<Provider, string>>

/**
 * The first model decides the main provider and uses `apiKey` (or its entry in `keys`).
 * Models of the other provider are a fallback, tried only if `keys` has that provider's key.
 */
export function httpAi(opts: { appUrl?: string; fetchImpl?: typeof fetch } = {}): AiClient {
  const clients: Record<Provider, AiClient> = { openrouter: httpOpenRouter(opts), meta: httpMeta(opts) }
  return {
    async chat({ apiKey, keys, models, ...rest }) {
      const list = models.map((m) => m.trim()).filter(Boolean)
      if (!list.length) throw new AiError("no model", 400)
      const main = providerOf(list[0])
      const groups: { provider: Provider; models: string[]; key: string }[] = []
      for (const provider of [main, main === "meta" ? "openrouter" : "meta"] as Provider[]) {
        const key = (provider === main ? keys?.[provider] || apiKey : keys?.[provider]) ?? ""
        const ms = list.filter((m) => providerOf(m) === provider)
        if (ms.length && key) groups.push({ provider, models: ms, key })
      }
      if (!groups.length) throw new AiError("no key for the model provider", 401)
      let last: unknown
      for (const g of groups) {
        try {
          return await clients[g.provider].chat({ ...rest, apiKey: g.key, models: g.models })
        } catch (e) {
          last = e
        }
      }
      throw last
    },
    transcribe: (o) => clients.openrouter.transcribe!(o),
  }
}
