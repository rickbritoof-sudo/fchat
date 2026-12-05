import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import type { AiClient, ChatMessage } from "./ai/openrouter"
import type { InstagramPublisher } from "./instagram-publish"
import { setSwitch } from "./switches"
import { THREADS_SCOPES } from "./threads"
import { storeReply } from "./threads-replies"
import { runThreadsTriggers } from "./threads-triggers"
import { runThreadsAutoReplies } from "./threads-auto"
import { saveAiSettings, saveApiKey, setAiEnabled } from "./ai/settings"

const KEY = randomBytes(32).toString("base64")
const T0 = new Date("2026-12-10T12:00:00Z")

describe("Threads: leads (phase 6d)", () => {
  let db: Db
  let userId: string
  let th: string
  let thNoAgent: string
  let calls: string[]
  let prompts: ChatMessage[][]
  let answer: string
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
    thNoAgent = await account(userId, "th-2", "outra", true)
    for (const a of [th, thNoAgent]) await setSwitch(db, actor, a, "automation", true)
  })

  const reply = async (acc: string, replyId: string, username: string, text: string, post = "p1", at = T0) => {
    await storeReply(db, { id: acc, username: acc === th ? "rick" : "outra" }, { replyId, rootPostId: post, username, text, at }, "poll")
    await db.query(`update threads_replies set created_at = $2 where reply_id = $1`, [replyId, at])
  }
  const cycle = async (now: Date) => {
    await runThreadsTriggers({ db, encKey: KEY, publisher: pub, now: () => now, sleep: async () => {}, waitMs: 0 })
    return runThreadsAutoReplies({ db, ai, encKey: KEY, publisher: pub, client, now: () => now, sleep: async () => {}, waitMs: 0, delayMin: () => 0 })
  }
  const contacts = (acc: string) => db.query<any>(`select * from contacts where ig_account_id = $1 order by created_at`, [acc]) // eslint-disable-line @typescript-eslint/no-explicit-any
  const trigger = async (acc: string) => {
    await db.query(`insert into threads_triggers (user_id, ig_account_id, name, keywords_include, reply_text, is_active, approved_at) values ($1, $2, 'c', '{link,quero}', 'Aqui: https://x.com', true, now())`, [userId, acc])
  }
  const autoOn = (acc: string) => db.query(`insert into threads_auto_reply (ig_account_id, user_id, enabled, approved_by, approved_at) values ($1, $2, true, 'panel', now())`, [acc, userId])

  it("a keyword trigger makes a lead of this profile: origin threads, post, keyword and the person's own words", async () => {
    await trigger(th)
    await reply(th, "r1", "Maria", "Oi! Quero saber das facetas", "post-9")
    await cycle(T0)
    expect(calls).toHaveLength(1)
    const [c] = await contacts(th)
    expect(c).toMatchObject({ username: "Maria", source_channel: "threads", source_post_id: "post-9", source_keyword: "quero", source_intent: "Oi! Quero saber das facetas", igsid: "threads:maria" })
    expect(await db.query(`select 1 from crm_deals where contact_id = $1`, [c.id])).toHaveLength(1) // opens a card in the funnel
  })

  it("no duplicate contact; the first touch keeps the origin", async () => {
    await trigger(th)
    await reply(th, "r1", "maria", "quero", "p1")
    await reply(th, "r2", "MARIA", "link por favor", "p2", new Date(T0.getTime() + 1000))
    await cycle(T0)
    const rows = await contacts(th)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ source_post_id: "p1", source_keyword: "quero", source_intent: "quero" })
    expect(await db.query(`select 1 from crm_deals where contact_id = $1`, [rows[0].id])).toHaveLength(1)
  })

  it("leads stay inside their own profile", async () => {
    await trigger(th)
    await trigger(thNoAgent)
    await reply(th, "r1", "maria", "quero", "p1")
    await reply(thNoAgent, "r2", "maria", "quero", "p1")
    await cycle(T0)
    expect(await contacts(th)).toHaveLength(1)
    expect(await contacts(thNoAgent)).toHaveLength(1)
    expect((await contacts(th))[0].id).not.toBe((await contacts(thNoAgent))[0].id)
  })

  it("a reply the AI answers is a lead too (no keyword); one nobody answered is not", async () => {
    await autoOn(th)
    await reply(th, "r1", "ana", "Amei o curso!")
    answer = "[HUMANO]"
    await reply(th, "r2", "bia", "qual o preço?", "p1", new Date(T0.getTime() + 1000))
    await cycle(T0)
    expect(await contacts(th)).toHaveLength(0) // both were left for the team (handoff)
    answer = "Que bom que gostou! 💛"
    await reply(th, "r3", "caio", "Adorei!", "p2", new Date(T0.getTime() + 2000))
    await cycle(new Date(T0.getTime() + 2000))
    const rows = await contacts(th)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ username: "caio", source_channel: "threads", source_post_id: "p2", source_keyword: null, source_intent: "Adorei!" })
  })

  it("replies that nothing answered (no trigger, automation off) create no contact", async () => {
    await trigger(th)
    await reply(th, "r1", "ana", "bom dia")
    await cycle(T0)
    expect(await contacts(th)).toHaveLength(0)
  })
})
