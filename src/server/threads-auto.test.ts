import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient, ChatMessage } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"
import type { InstagramPublisher } from "./instagram-publish"
import { setSwitch } from "./switches"
import { THREADS_SCOPES } from "./threads"
import { storeReply } from "./threads-replies"
import { runThreadsTriggers } from "./threads-triggers"
import { runThreadsAutoReplies } from "./threads-auto"
import { saveAiSettings, saveApiKey, setAiEnabled } from "./ai/settings"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const T0 = new Date("2026-12-10T12:00:00Z")
const MIN = 60_000

describe("Threads: answer any reply (phase 6c)", () => {
  let db: Db
  let userId: string
  let th: string
  let thNoAgent: string
  let calls: string[]
  let prompts: ChatMessage[][]
  let answer: string
  let deps: CoordinatorDeps
  let readKey: string
  const actor = { userId: "", keyId: null, keyName: "panel" }

  const pub: InstagramPublisher = {
    async createContainer(_t, u, f) { calls.push(`${u}:${f.reply_to_id}:${f.text}`); return { id: `c-${f.reply_to_id}` } },
    async containerStatus() { return { status_code: "FINISHED" } },
    async publish(_t, _u, id) { return { id: `pub-${id}` } },
    async permalink() { return null },
    async comment() { return { id: "x" } },
    async quota() { return null },
  }
  const ai: AiClient = {
    async chat({ messages, models }) { prompts.push(messages); return { text: answer, model: models[0], promptTokens: 1, completionTokens: 1, costUsd: 0.001 } },
    async transcribe() { return { text: "", costUsd: 0 } },
  }
  const client = { listOwnPosts: async () => ({ data: [{ id: "p1", text: "Curso de facetas em Guarulhos" }] }) }

  const account = async (uid: string, id: string, username: string, agent: boolean) => {
    const [a] = await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, scopes) values ($1, $2, $3, $4, now() + interval '60 days', 'threads', $5) returning id`, [uid, id, username, encrypt("tok", KEY), THREADS_SCOPES])
    if (agent) await db.query(`update ig_accounts set ai_agent_id = (select id from ai_agents where user_id = $1 order by created_at limit 1) where id = $2`, [uid, a.id])
    return a.id
  }

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://", url: "" })
    calls = []
    prompts = []
    answer = "Que bom que gostou! A turma é pequena, vem conhecer 💛"
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    actor.userId = userId
    await saveAiSettings(db, userId, { model: "provider/model", fallbackModel: "", assistantName: "", businessName: "Conta", knowledge: "Turmas pequenas.", tone: "", handoffMessage: "", monthlyBudgetUsd: 10, maxReplies: 10, privacyStrict: true })
    await saveApiKey(db, userId, "sk-or-v1-x", KEY)
    await setAiEnabled(db, userId, true)
    th = await account(userId, "th-1", "rick", true)
    thNoAgent = await account(userId, "th-2", "sem", false)
    await db.query(`update ig_accounts set ai_agent_id = null where id = $1`, [thNoAgent])
    for (const a of [th, thNoAgent]) await setSwitch(db, actor, a, "automation", true)
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const k = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    readKey = k.value
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) => handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const on = async (acc = th) => (await call("POST", `/accounts/${acc}/threads/auto-reply/approve`, { confirmedByOwner: true })).status
  const reply = async (acc: string, replyId: string, username: string, text: string, post = "p1", at = T0) => {
    await storeReply(db, { id: acc, username: acc === th ? "rick" : "sem" }, { replyId, rootPostId: post, username, text, at }, "poll")
    await db.query(`update threads_replies set created_at = $2 where reply_id = $1`, [replyId, at])
  }
  const cycle = async (now: Date) => {
    await runThreadsTriggers({ db, encKey: KEY, publisher: pub, now: () => now, sleep: async () => {}, waitMs: 0 })
    return runThreadsAutoReplies({ db, ai, encKey: KEY, publisher: pub, client, now: () => now, sleep: async () => {}, waitMs: 0, delayMin: () => 5 })
  }
  const row = async (replyId: string) => (await db.query<any>(`select * from threads_replies where reply_id = $1`, [replyId]))[0] // eslint-disable-line @typescript-eslint/no-explicit-any

  it("born off; only the owner's yes turns it on; off needs no yes; audited; read-only key and foreign kinds are refused", async () => {
    const r = b(await call("GET", `/accounts/${th}/threads/auto-reply`))
    expect(r.autoReply).toMatchObject({ enabled: false, hasAgent: true, delivery: "public_reply" })
    const noYes = await call("POST", `/accounts/${th}/threads/auto-reply/approve`, {})
    expect(noYes.status).toBe(422)
    expect(b(noYes).error.code).toBe("owner_confirmation_required")
    expect(await on()).toBe(200)
    expect(b(await call("GET", `/accounts/${th}/threads/auto-reply`)).autoReply).toMatchObject({ enabled: true })
    expect((await call("POST", `/accounts/${th}/threads/auto-reply/disable`, {})).status).toBe(200)
    expect(b(await call("GET", `/accounts/${th}/threads/auto-reply`)).autoReply).toMatchObject({ enabled: false, approvedAt: null })
    expect((await call("POST", `/accounts/${th}/threads/auto-reply/approve`, { confirmedByOwner: true }, `Bearer ${readKey}`)).status).toBe(403)
    const actions = (await db.query<{ action: string }>(`select action from coordinator_audit order by created_at`)).map((a) => a.action)
    expect(actions).toEqual(expect.arrayContaining(["threads_auto_reply.approve", "threads_auto_reply.disable"]))
  })

  it("needs an AI agent on the profile", async () => {
    const r = await call("POST", `/accounts/${thNoAgent}/threads/auto-reply/approve`, { confirmedByOwner: true })
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("no_agent")
  })

  it("off: nothing is answered", async () => {
    await reply(th, "r1", "ana", "amei!")
    expect(await cycle(new Date(T0.getTime() + 20 * MIN))).toBe(0)
    expect(calls).toEqual([])
    expect((await row("r1")).status).toBe("new")
  })

  it("waits a few minutes, then answers once in public with the post as context", async () => {
    await on()
    await reply(th, "r1", "ana", "Amei o curso!")
    expect(await cycle(new Date(T0.getTime() + 1 * MIN))).toBe(0) // queued, not answered right away
    expect((await row("r1")).status).toBe("queued")
    expect(calls).toEqual([])
    expect(await cycle(new Date(T0.getTime() + 4 * MIN))).toBe(0) // still waiting
    expect(await cycle(new Date(T0.getTime() + 7 * MIN))).toBe(1)
    expect(calls).toEqual([`th-1:r1:${answer}`])
    const r = await row("r1")
    expect(r).toMatchObject({ status: "replied", auto_text: answer, public_reply_id: "pub-c-r1" })
    expect(JSON.stringify(prompts)).toContain("Curso de facetas em Guarulhos")
    expect(await cycle(new Date(T0.getTime() + 30 * MIN))).toBe(0) // never twice
    expect(calls.length).toBe(1)
  })

  it("once per person per post; another post or another person is answered; own replies never", async () => {
    await on()
    await reply(th, "r1", "ana", "amei")
    await reply(th, "r2", "ana", "e o horário?", "p1", new Date(T0.getTime() + 1000))
    await reply(th, "r3", "ana", "amei de novo", "p2")
    await reply(th, "r4", "bia", "lindo")
    await reply(th, "r5", "rick", "obrigado a todos")
    await cycle(T0)
    await cycle(new Date(T0.getTime() + 10 * MIN))
    expect(calls.map((c) => c.split(":")[1]).sort()).toEqual(["r1", "r3", "r4"])
    expect((await row("r2")).status).toBe("ignored")
    expect((await row("r2")).error).toMatch(/already has an answer/)
    expect(await row("r5")).toBeUndefined() // our own reply is never even stored
  })

  it("a keyword trigger answers first and the person is not answered twice", async () => {
    await on()
    const [{ id: tid }] = await db.query<{ id: string }>(`insert into threads_triggers (user_id, ig_account_id, name, keywords_include, reply_text, is_active, approved_at) values ($1, $2, 'c', '{link}', 'Aqui: https://x.com', true, now()) returning id`, [userId, th])
    expect(tid).toBeTruthy()
    await reply(th, "r1", "ana", "me manda o link")
    await reply(th, "r2", "ana", "valeu!")
    await reply(th, "r3", "bia", "lindo")
    await cycle(T0)
    await cycle(new Date(T0.getTime() + 10 * MIN))
    expect(calls.map((c) => c.split(":")[1]).sort()).toEqual(["r1", "r3"])
    expect((await row("r2")).status).toBe("ignored")
  })

  it("stays quiet when the agent hands off or the text is not for public (link, price)", async () => {
    await on()
    await reply(th, "r1", "ana", "qual o preço?")
    answer = "[HUMANO]"
    await cycle(T0)
    await cycle(new Date(T0.getTime() + 10 * MIN))
    expect((await row("r1")).status).toBe("ignored")
    await reply(th, "r2", "bia", "como faço?", "p1", new Date(T0.getTime() + 11 * MIN))
    answer = "Acesse https://x.com/compre agora"
    await cycle(new Date(T0.getTime() + 11 * MIN))
    await cycle(new Date(T0.getTime() + 20 * MIN))
    expect((await row("r2")).status).toBe("ignored")
    expect(calls).toEqual([])
  })

  it("switch off, old replies, other accounts and failures: nothing leaks, the token never shows", async () => {
    await on()
    await setSwitch(db, actor, th, "automation", false)
    await reply(th, "r1", "ana", "amei")
    await cycle(T0)
    await cycle(new Date(T0.getTime() + 10 * MIN))
    expect(calls).toEqual([])
    await setSwitch(db, actor, th, "automation", true)
    await reply(th, "r2", "bia", "antigo", "p1", new Date(T0.getTime() - 30 * 3600_000))
    const failing: InstagramPublisher = { ...pub, async createContainer() { throw new Error("boom access_token=SECRET123") } }
    await reply(th, "r3", "caio", "oi")
    await runThreadsAutoReplies({ db, ai, encKey: KEY, publisher: failing, client, now: () => T0, delayMin: () => 0, sleep: async () => {}, waitMs: 0 })
    await runThreadsAutoReplies({ db, ai, encKey: KEY, publisher: failing, client, now: () => new Date(T0.getTime() + MIN), delayMin: () => 0, sleep: async () => {}, waitMs: 0 })
    const r3 = await row("r3")
    expect(r3.status).toBe("failed")
    expect(r3.error).toContain("access_token=***")
    expect(r3.error).not.toContain("SECRET123")
    expect((await row("r2")).status).toBe("new")
  })

  it("a reply left sending is marked failed, not sent twice", async () => {
    await on()
    await reply(th, "r1", "ana", "amei")
    await db.query(`update threads_replies set status = 'sending', auto_due_at = $2 where reply_id = $1`, ["r1", T0])
    await runThreadsAutoReplies({ db, ai, encKey: KEY, publisher: pub, client, now: () => new Date(T0.getTime() + 20 * MIN) })
    expect((await row("r1")).status).toBe("failed")
    expect(calls).toEqual([])
  })
})
