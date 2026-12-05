import { randomBytes } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { AiError } from "./openrouter"
import { httpMeta, metaCostUsd, validMetaKey, META_MODELS } from "./meta"
import { httpAi } from "./client"
import { getAiSettings, getApiKey, monthSpend, saveAiSettings, saveApiKey, saveProvider, setAiEnabled } from "./settings"
import { runTurn } from "./assistant"

const ENC = randomBytes(32).toString("base64")
const GOOD = "LLM_1607358788850350_abcDEF123456secret"

const answer = (usage: object, model = "muse-spark-1.3") =>
  new Response(JSON.stringify({ model, choices: [{ message: { content: " Abrimos às 9h. " } }], usage }), { status: 200 })

describe("Meta key format", () => {
  it("accepts LLM_<id>_<secret> and rejects the rest", () => {
    expect(validMetaKey(GOOD)).toBe(true)
    for (const bad of ["", "sk-or-v1-abcdefgh", "LLM_123", "LLM__secretsecret", "llm_1_secretsecret", "LLM_1_short"]) expect(validMetaKey(bad)).toBe(false)
  })
  it("a bad key is a permanent 401 and never reaches the network", async () => {
    let calls = 0
    const fetchImpl = (async () => (calls++, answer({}))) as unknown as typeof fetch
    const p = httpMeta({ fetchImpl }).chat({ apiKey: "sk-or-v1-abcdefgh", models: ["muse-spark-1.3"], messages: [] })
    await expect(p).rejects.toMatchObject({ status: 401, permanent: true })
    expect(calls).toBe(0)
  })
})

describe("Meta cost from the price table", () => {
  it("prices each model per million tokens", () => {
    expect(metaCostUsd("muse-spark-1.3", 1_000_000, 1_000_000)).toBeCloseTo(1.25 + 4.25)
    expect(metaCostUsd("muse-ember-1.0", 1_000_000, 1_000_000)).toBeCloseTo(0.1 + 0.5)
    expect(metaCostUsd("muse-wonder-1.0", 1_000_000, 1_000_000)).toBeCloseTo(4 + 20)
    expect(metaCostUsd("muse-spark-1.3", 1_000_000, 0, 400_000)).toBeCloseTo(0.6 * 1.25 + 0.4 * 0.15)
    expect(metaCostUsd("unknown", 10, 10)).toBe(0)
  })
  it("offers only the three Standard models", () => {
    expect(META_MODELS.map((m) => m.id)).toEqual(["muse-spark-1.3", "muse-ember-1.0", "muse-wonder-1.0"])
  })
  it("the client computes costUsd and asks for a generous output limit", async () => {
    let body: { max_tokens: number } | undefined
    let url = ""
    const fetchImpl = (async (u: string, init: RequestInit) => {
      url = u
      body = JSON.parse(String(init.body))
      return answer({ prompt_tokens: 2000, completion_tokens: 500 })
    }) as unknown as typeof fetch
    const r = await httpMeta({ fetchImpl }).chat({ apiKey: GOOD, models: ["muse-spark-1.3"], messages: [], maxTokens: 600 })
    expect(url).toBe("https://api.meta.ai/v1/chat/completions")
    expect(body!.max_tokens).toBeGreaterThanOrEqual(2000)
    expect(r).toMatchObject({ text: "Abrimos às 9h.", model: "muse-spark-1.3", promptTokens: 2000, completionTokens: 500 })
    expect(r.costUsd).toBeCloseTo((2000 * 1.25 + 500 * 4.25) / 1e6)
  })
})

describe("Meta errors", () => {
  it("401 is not retried", async () => {
    let calls = 0
    const fetchImpl = (async () => (calls++, new Response(JSON.stringify({ error: { message: "bad key" } }), { status: 401 }))) as unknown as typeof fetch
    const p = httpMeta({ fetchImpl }).chat({ apiKey: GOOD, models: ["muse-spark-1.3"], messages: [] })
    await expect(p).rejects.toBeInstanceOf(AiError)
    await expect(p).rejects.toMatchObject({ status: 401, permanent: true })
    expect(calls).toBe(1) // rejects twice above awaits the same promise
  })
  it("402 and 403 are permanent too", async () => {
    for (const status of [402, 403]) {
      let calls = 0
      const fetchImpl = (async () => (calls++, new Response("{}", { status }))) as unknown as typeof fetch
      await expect(httpMeta({ fetchImpl }).chat({ apiKey: GOOD, models: ["muse-spark-1.3"], messages: [] })).rejects.toMatchObject({ status, permanent: true })
      expect(calls).toBe(1)
    }
  })
  it("5xx gets exactly one more try", async () => {
    let calls = 0
    const fetchImpl = (async () => (calls++, calls === 1 ? new Response("{}", { status: 503 }) : answer({ prompt_tokens: 1, completion_tokens: 1 }))) as unknown as typeof fetch
    const r = await httpMeta({ fetchImpl }).chat({ apiKey: GOOD, models: ["muse-spark-1.3"], messages: [] })
    expect(r.text).toBe("Abrimos às 9h.")
    expect(calls).toBe(2)
    calls = 0
    const down = (async () => (calls++, new Response("{}", { status: 500 }))) as unknown as typeof fetch
    await expect(httpMeta({ fetchImpl: down }).chat({ apiKey: GOOD, models: ["muse-spark-1.3"], messages: [] })).rejects.toMatchObject({ status: 500 })
    expect(calls).toBe(2)
  })
})

describe("provider choice", () => {
  let db: Db
  let userId: string
  const clean = () => {
    delete process.env.OPENROUTER_API_KEY
    delete process.env.MODEL_API_KEY
  }
  beforeEach(async () => {
    clean()
    db = await openDb({ pgliteDir: "memory://" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@clinica.com', 'x') returning id`)
    userId = u.id
  })
  afterEach(clean)

  it("defaults to OpenRouter and keeps the two keys apart", async () => {
    expect(await getAiSettings(db, userId)).toMatchObject({ provider: "openrouter", model: "openrouter/free", metaModel: "muse-spark-1.3", hasMetaKey: false })
    await saveApiKey(db, userId, "sk-or-v1-secret", ENC)
    await saveApiKey(db, userId, GOOD, ENC, "meta")
    expect(await getApiKey(db, userId, ENC)).toBe("sk-or-v1-secret")
    await saveProvider(db, userId, { provider: "meta", metaModel: "muse-ember-1.0" })
    expect(await getApiKey(db, userId, ENC)).toBe(GOOD)
    const s = await getAiSettings(db, userId)
    expect(s).toMatchObject({ provider: "meta", model: "muse-ember-1.0", openrouterModel: "openrouter/free", hasKey: true })
    const [raw] = await db.query<{ meta_api_key_enc: Uint8Array }>(`select meta_api_key_enc from ai_settings where user_id = $1`, [userId])
    expect(Buffer.from(raw.meta_api_key_enc).toString("utf8")).not.toContain(GOOD)
  })

  it("MODEL_API_KEY in the environment wins over the saved Meta key", async () => {
    await saveApiKey(db, userId, GOOD, ENC, "meta")
    process.env.MODEL_API_KEY = "LLM_999_fromEnvironmentSecret"
    expect(await getApiKey(db, userId, ENC, "meta")).toBe("LLM_999_fromEnvironmentSecret")
    expect(await getAiSettings(db, userId)).toMatchObject({ metaKeyFromEnv: true, hasMetaKey: true })
    process.env.OPENROUTER_API_KEY = "sk-or-v1-env"
    expect(await getApiKey(db, userId, ENC, "openrouter")).toBe("sk-or-v1-env")
  })

  it("simulates a DM on Meta with the key from the environment: text, cost > 0, counted in the monthly limit", async () => {
    process.env.MODEL_API_KEY = GOOD
    await saveAiSettings(db, userId, { model: "openrouter/free", fallbackModel: "", assistantName: "Sofia", businessName: "Clínica Sares", knowledge: "Abrimos às 9h.", tone: "", handoffMessage: "", monthlyBudgetUsd: 5, maxReplies: 10, privacyStrict: true })
    await saveProvider(db, userId, { provider: "meta" })
    await setAiEnabled(db, userId, true)
    let auth = ""
    let model = ""
    const fetchImpl = (async (_u: string, init: RequestInit) => {
      auth = (init.headers as Record<string, string>).Authorization
      model = JSON.parse(String(init.body)).model
      return answer({ prompt_tokens: 3000, completion_tokens: 800 })
    }) as unknown as typeof fetch
    const r = await runTurn({ db, ai: httpAi({ fetchImpl }), encKey: ENC }, { userId, source: "simulator", history: [], text: "Que horas vocês abrem?" })
    expect(r).toMatchObject({ kind: "reply", text: "Abrimos às 9h.", model: "muse-spark-1.3" })
    expect(auth).toBe(`Bearer ${GOOD}`)
    expect(model).toBe("muse-spark-1.3")
    const expected = (3000 * 1.25 + 800 * 4.25) / 1e6
    if (r.kind === "reply") expect(r.costUsd).toBeCloseTo(expected)
    expect(expected).toBeGreaterThan(0)
    expect(await monthSpend(db, userId)).toBeCloseTo(expected)
  })

  it("a fallback of the other provider is used only when that key exists", async () => {
    const seen: string[] = []
    const fetchImpl = (async (u: string) => {
      seen.push(u)
      return u.includes("meta.ai") ? new Response("{}", { status: 403 }) : new Response(JSON.stringify({ model: "x/y", choices: [{ message: { content: "ok" } }], usage: { cost: 0.01 } }), { status: 200 })
    }) as unknown as typeof fetch
    const ai = httpAi({ fetchImpl })
    const msgs = [{ role: "user" as const, content: "oi" }]
    await expect(ai.chat({ apiKey: GOOD, models: ["muse-spark-1.3", "x/y"], messages: msgs })).rejects.toMatchObject({ status: 403 })
    expect(seen).toHaveLength(1)
    const r = await ai.chat({ apiKey: GOOD, keys: { meta: GOOD, openrouter: "sk-or-v1-abcdefgh" }, models: ["muse-spark-1.3", "x/y"], messages: msgs })
    expect(r.text).toBe("ok")
    expect(seen.at(-1)).toContain("openrouter.ai")
  })
})
