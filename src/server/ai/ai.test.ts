import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import type { AiClient, ChatMessage } from "./openrouter"
import { httpOpenRouter, AiError } from "./openrouter"
import { detectHandoff, parseModelAnswer } from "./rules"
import { buildMessages, systemPrompt } from "./prompt"
import { getAiSettings, getApiKey, monthSpend, saveAiSettings, saveApiKey, setAiEnabled } from "./settings"
import { runTurn, trailingAiReplies } from "./assistant"

const KEY = randomBytes(32).toString("base64")

function fakeAi(answer = "Abrimos de segunda a sexta, das 9h às 18h.", cost = 0.0012) {
  const calls: { models: string[]; messages: ChatMessage[]; apiKey: string }[] = []
  const ai: AiClient = {
    async chat({ apiKey, models, messages }) {
      calls.push({ apiKey, models, messages })
      return { text: answer, model: models[0], promptTokens: 100, completionTokens: 20, costUsd: cost }
    },
  }
  return { ai, calls }
}

const BASE = {
  model: "provider/main-model",
  fallbackModel: "provider/backup-model",
  assistantName: "Sofia",
  businessName: "Clínica Sares",
  knowledge: "Horário: segunda a sexta, 9h às 18h.",
  tone: "",
  handoffMessage: "",
  monthlyBudgetUsd: 5,
  maxReplies: 10,
  privacyStrict: true,
}

describe("handoff rules", () => {
  it.each([
    ["Estou com muita dor no dente", "urgent"],
    ["meu dente tá sangrando", "urgent"],
    ["rosto inchado desde ontem", "urgent"],
    ["Quero falar com uma pessoa", "asked_human"],
    ["tem atendente?", "asked_human"],
    ["vou reclamar no procon", "complaint"],
    ["quero cancelar minha consulta", "complaint"],
    ["Tem desconto à vista?", "discount"],
    ["faz mais barato?", "discount"],
  ])("%s → %s", (text, reason) => {
    expect(detectHandoff(text)).toBe(reason)
  })

  it.each(["Qual o horário de vocês?", "Quanto custa a limpeza?", "Vocês atendem convênio?", "eu pus aparelho ano passado", "meu negócio é perto"])(
    "%s → no handoff",
    (text) => {
      expect(detectHandoff(text)).toBeNull()
    },
  )

  it("reads the [HUMANO] marker anywhere in the answer", () => {
    expect(parseModelAnswer("[HUMANO] Vou chamar alguém da equipe.")).toEqual({ text: "Vou chamar alguém da equipe.", handoff: true })
    expect(parseModelAnswer("Claro! [humano]")).toEqual({ text: "Claro!", handoff: true })
    expect(parseModelAnswer("Abrimos às 9h.")).toEqual({ text: "Abrimos às 9h.", handoff: false })
  })
})

describe("prompt", () => {
  it("carries the knowledge base, the business and the conversation", () => {
    const msgs = buildMessages(BASE, [
      { direction: "in", text: "oi" },
      { direction: "out", text: "Olá! Como posso ajudar?" },
    ], "que horas abrem?")
    expect(msgs[0].role).toBe("system")
    expect(msgs[0].content).toContain("Clínica Sares")
    expect(msgs[0].content).toContain("segunda a sexta")
    expect(msgs.slice(1).map((m) => m.role)).toEqual(["user", "assistant", "user"])
    expect(msgs.at(-1)?.content).toBe("que horas abrem?")
  })

  it("an empty knowledge base sends everything to a person", () => {
    expect(systemPrompt({ ...BASE, knowledge: "" })).toContain("chame a equipe")
  })

  it("counts AI answers since a person last wrote", () => {
    expect(
      trailingAiReplies([
        { direction: "out", text: "a", byAi: true },
        { direction: "out", text: "b", byHuman: true },
        { direction: "in", text: "c" },
        { direction: "out", text: "d", byAi: true },
        { direction: "out", text: "e", byAi: true },
      ]),
    ).toBe(2)
  })
})

describe("settings and turns", () => {
  let db: Db
  let userId: string

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@clinica.com', 'x') returning id`)
    userId = u.id
  })

  it("starts off, with no key and no model", async () => {
    const s = await getAiSettings(db, userId)
    expect(s.enabled).toBe(false)
    expect(s.hasKey).toBe(false)
    expect(s.model).toBe("openrouter/free")
  })

  it("saves the settings and keeps the key encrypted", async () => {
    await saveAiSettings(db, userId, BASE)
    await saveApiKey(db, userId, "sk-or-v1-secret", KEY)
    await setAiEnabled(db, userId, true)
    const s = await getAiSettings(db, userId)
    expect(s).toMatchObject({ enabled: true, hasKey: true, model: "provider/main-model", businessName: "Clínica Sares" })
    const [raw] = await db.query<{ api_key_enc: Uint8Array }>(`select api_key_enc from ai_settings where user_id = $1`, [userId])
    expect(Buffer.from(raw.api_key_enc).toString("utf8")).not.toContain("sk-or-v1-secret")
    expect(await getApiKey(db, userId, KEY)).toBe("sk-or-v1-secret")
    await saveApiKey(db, userId, "", KEY)
    expect((await getAiSettings(db, userId)).hasKey).toBe(false)
  })

  it("answers with the model and records the cost", async () => {
    await saveAiSettings(db, userId, BASE)
    await saveApiKey(db, userId, "sk-or-v1-secret", KEY)
    const { ai, calls } = fakeAi()
    const r = await runTurn({ db, ai, encKey: KEY }, { userId, source: "simulator", history: [], text: "Que horas vocês abrem?" })
    expect(r).toMatchObject({ kind: "reply", text: "Abrimos de segunda a sexta, das 9h às 18h." })
    expect(calls[0].models).toEqual(["provider/main-model", "provider/backup-model"])
    expect(calls[0].apiKey).toBe("sk-or-v1-secret")
    expect(await monthSpend(db, userId)).toBeCloseTo(0.0012)
  })

  it("calls a person without asking the model when a rule matches", async () => {
    await saveAiSettings(db, userId, { ...BASE, handoffMessage: "Já chamo a equipe!" })
    await saveApiKey(db, userId, "k", KEY)
    const { ai, calls } = fakeAi()
    const r = await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "estou com muita dor" })
    expect(r).toEqual({ kind: "handoff", reason: "urgent", text: "Já chamo a equipe!", costUsd: 0 })
    expect(calls).toHaveLength(0)
  })

  it("calls a person when the model says it does not know", async () => {
    await saveAiSettings(db, userId, BASE)
    await saveApiKey(db, userId, "k", KEY)
    const { ai } = fakeAi("[HUMANO] Não tenho essa informação, vou chamar alguém da equipe.")
    const r = await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "Vocês fazem implante?" })
    expect(r).toMatchObject({ kind: "handoff", reason: "unknown", text: "Não tenho essa informação, vou chamar alguém da equipe." })
  })

  it("calls a person after too many AI answers in a row", async () => {
    await saveAiSettings(db, userId, { ...BASE, maxReplies: 2 })
    await saveApiKey(db, userId, "k", KEY)
    const { ai, calls } = fakeAi()
    const history = [
      { direction: "in" as const, text: "a" },
      { direction: "out" as const, text: "b", byAi: true },
      { direction: "in" as const, text: "c" },
      { direction: "out" as const, text: "d", byAi: true },
    ]
    const r = await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history, text: "e aí?" })
    expect(r).toMatchObject({ kind: "handoff", reason: "too_many" })
    expect(calls).toHaveLength(0)
  })

  it("does not run without a key, without a model or over the monthly limit", async () => {
    const { ai, calls } = fakeAi("ok", 3)
    await saveAiSettings(db, userId, { ...BASE, model: "" })
    expect(await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "oi" })).toEqual({ kind: "unavailable", why: "no_model" })
    await saveAiSettings(db, userId, BASE)
    expect(await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "oi" })).toEqual({ kind: "unavailable", why: "no_key" })
    await saveApiKey(db, userId, "k", KEY)
    await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "oi" }) // costs 3
    await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "oi" }) // costs 3, total 6 > 5
    expect(await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "oi" })).toEqual({ kind: "unavailable", why: "budget" })
    expect(calls).toHaveLength(2)
  })

  it("OPENROUTER_API_KEY in the environment wins over the saved key", async () => {
    process.env.OPENROUTER_API_KEY = "from-env"
    try {
      await saveApiKey(db, userId, "saved", KEY)
      expect(await getApiKey(db, userId, KEY)).toBe("from-env")
      expect((await getAiSettings(db, userId)).keyFromEnv).toBe(true)
    } finally {
      delete process.env.OPENROUTER_API_KEY
    }
  })
})

describe("OpenRouter client", () => {
  it("sends the models, the privacy filter and reads the cost", async () => {
    let sent: { url: string; init: RequestInit } | undefined
    const fetchImpl = (async (url: string, init: RequestInit) => {
      sent = { url, init }
      return new Response(
        JSON.stringify({ model: "provider/main-model", choices: [{ message: { content: " Olá! " } }], usage: { prompt_tokens: 10, completion_tokens: 2, cost: 0.0001 } }),
        { status: 200 },
      )
    }) as unknown as typeof fetch
    const r = await httpOpenRouter({ fetchImpl }).chat({ apiKey: "k", models: ["provider/main-model", "provider/backup"], messages: [{ role: "user", content: "oi" }] })
    expect(r).toEqual({ text: "Olá!", model: "provider/main-model", promptTokens: 10, completionTokens: 2, costUsd: 0.0001 })
    expect(sent?.url).toBe("https://openrouter.ai/api/v1/chat/completions")
    const body = JSON.parse(String(sent?.init.body))
    expect(body).toMatchObject({ model: "provider/main-model", models: ["provider/main-model", "provider/backup"], provider: { data_collection: "deny" } })
    expect((sent?.init.headers as Record<string, string>).Authorization).toBe("Bearer k")
  })

  it("turns an OpenRouter error into AiError", async () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ error: { message: "Insufficient credits", code: 402 } }), { status: 402 })) as unknown as typeof fetch
    const p = httpOpenRouter({ fetchImpl }).chat({ apiKey: "k", models: ["m"], messages: [] })
    await expect(p).rejects.toBeInstanceOf(AiError)
    await expect(p).rejects.toMatchObject({ status: 402, permanent: true })
  })
})
