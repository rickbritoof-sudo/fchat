import { readFileSync } from "node:fs"
import path from "node:path"
import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import type { IgMessage, InstagramClient } from "../instagram"
import { ingest, toIngestItems } from "../engine/ingest"
import { processPending, type EngineDeps } from "../engine/engine"
import type { AiClient, ChatMessage } from "./openrouter"
import { saveAgentSettings, saveApiKey, saveModelSettings, setAiEnabled, getAiSettings } from "./settings"
import { addKeywordTrigger, listTriggers, saveStoryTrigger } from "./triggers"
import { addLesson, listLessons } from "./lessons"
import { createAgent, deleteAgent, firstAgentId, listAgents, ownAgent, setAccountAgent } from "./agents"

const KEY = randomBytes(32).toString("base64")
const CLINIC = "17841400000000001"
const COURSES = "17841400000000002"

function fakeIg() {
  const sent: { from: string; message: IgMessage }[] = []
  const client: InstagramClient = {
    async sendMessage(_t, igId, _to, message) {
      sent.push({ from: igId, message })
      return { message_id: `out${sent.length}` }
    },
    async replyToComment() {
      return { id: "r" }
    },
    async getProfile() {
      return { is_user_follow_business: true }
    },
    async getMedia(_t, id) {
      return { id, timestamp: new Date().toISOString() }
    },
    async listMedia() {
      return { data: [] }
    },
    async getMe() {
      return { user_id: CLINIC, username: "clinica" }
    },
    async subscribe() {},
    async refreshToken() {
      return { access_token: "x", expires_in: 1 }
    },
  }
  return { client, sent }
}

const dm = (to: string, from: string, text: string, mid: string) => ({
  object: "instagram",
  entry: [{ id: to, time: 1, messaging: [{ sender: { id: from }, recipient: { id: to }, timestamp: 1, message: { mid, text } }] }],
})

const BASE = { assistantName: "", businessName: "", tone: "", handoffMessage: "", maxReplies: 10 }

describe("AI agents per connected account", () => {
  let db: Db
  let ig: ReturnType<typeof fakeIg>
  let calls: ChatMessage[][]
  let deps: EngineDeps
  let userId: string
  let clinicAcc: string
  let coursesAcc: string
  let clinicAgent: string
  let coursesAgent: string

  const addAccount = async (igId: string, username: string) =>
    (
      await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
         values ($1, $2, $3, $4, now() + interval '60 days') returning id`,
        [userId, igId, username, encrypt("tok", KEY)],
      )
    )[0].id

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ig = fakeIg()
    calls = []
    const ai: AiClient = {
      async chat({ messages, models }) {
        calls.push(messages)
        return { text: "Resposta.", model: models[0], promptTokens: 1, completionTokens: 1, costUsd: 0.001 }
      },
    }
    deps = { db, ig: ig.client, ai, encKey: KEY }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    clinicAcc = await addAccount(CLINIC, "clinicasares")
    // a new installation: the first agent is created on demand and takes the accounts already there
    clinicAgent = await firstAgentId(db, userId)
    coursesAgent = await createAgent(db, userId, "Atendente Cursos")
    // with two agents, a new account waits for the team to pick one
    coursesAcc = await addAccount(COURSES, "saresclass")
    await saveModelSettings(db, userId, { model: "provider/model", fallbackModel: "", monthlyBudgetUsd: 10, privacyStrict: true })
    await saveApiKey(db, userId, "sk-or-v1-x", KEY)
    await saveAgentSettings(db, userId, clinicAgent, { ...BASE, knowledge: "BASE CLINICA: limpeza R$ 150" })
    await saveAgentSettings(db, userId, coursesAgent, { ...BASE, knowledge: "BASE CURSOS: botox 2 dias", whatsappNumber: "5511988887777" })
    await setAiEnabled(db, userId, true, clinicAgent)
    await setAiEnabled(db, userId, true, coursesAgent)
  })

  async function hook(body: unknown) {
    await ingest(db, toIngestItems(body))
    await processPending(deps)
  }

  it("links the first account to the only agent, and leaves a new one without agent when there are several", async () => {
    const agents = await listAgents(db, userId)
    expect(agents.map((a) => [a.name, a.accounts.map((x) => x.username)])).toEqual([
      ["Agente principal", ["clinicasares"]],
      ["Atendente Cursos", []],
    ])
    await hook(dm(COURSES, "u1", "quero o curso", "m1"))
    expect(ig.sent).toHaveLength(0)
  })

  it("each account is answered by its own agent, with its own knowledge", async () => {
    await setAccountAgent(db, userId, coursesAcc, coursesAgent)
    await hook(dm(CLINIC, "u1", "quanto custa?", "m1"))
    await hook(dm(COURSES, "u2", "quanto custa?", "m2"))
    expect(calls[0][0].content).toContain("BASE CLINICA")
    expect(calls[0][0].content).not.toContain("BASE CURSOS")
    expect(calls[1][0].content).toContain("BASE CURSOS")
    expect(calls[1][0].content).not.toContain("BASE CLINICA")
    const out = await db.query<{ ai_agent_id: string }>(`select ai_agent_id from messages where direction = 'out' order by created_at`)
    expect(out.map((m) => m.ai_agent_id)).toEqual([clinicAgent, coursesAgent])
    const usage = await db.query<{ agent_id: string }>(`select agent_id from ai_usage order by id`)
    expect(usage.map((u) => u.agent_id)).toEqual([clinicAgent, coursesAgent])
  })

  it("one agent can answer several accounts", async () => {
    await setAccountAgent(db, userId, coursesAcc, clinicAgent)
    await hook(dm(COURSES, "u2", "oi", "m2"))
    expect(calls[0][0].content).toContain("BASE CLINICA")
    expect((await listAgents(db, userId))[0].accounts.map((a) => a.username)).toEqual(["clinicasares", "saresclass"])
  })

  it("an agent turned off does not answer its accounts, the others go on", async () => {
    await setAccountAgent(db, userId, coursesAcc, coursesAgent)
    await setAiEnabled(db, userId, false, clinicAgent)
    await hook(dm(CLINIC, "u1", "oi", "m1"))
    await hook(dm(COURSES, "u2", "oi", "m2"))
    expect(ig.sent.map((s) => s.from)).toEqual([COURSES])
  })

  it("keywords, story cases and lessons belong to the agent", async () => {
    await setAccountAgent(db, userId, coursesAcc, coursesAgent)
    await addKeywordTrigger(db, userId, { keywords: ["turma"], instruction: "Fale das turmas de março." }, coursesAgent)
    await saveStoryTrigger(db, userId, "story_reply", { enabled: true, instruction: "Clínica: story" }, clinicAgent)
    await saveStoryTrigger(db, userId, "story_reply", { enabled: true, instruction: "Cursos: story" }, coursesAgent)
    await addLesson(db, userId, { kind: "rule", answer: "REGRA CURSOS" }, coursesAgent)
    expect((await listTriggers(db, userId, clinicAgent)).map((t) => t.instruction)).toEqual(["Clínica: story"])
    expect(await listTriggers(db, userId, coursesAgent)).toHaveLength(2)
    expect(await listLessons(db, userId, { agentId: clinicAgent })).toHaveLength(0)

    await hook(dm(CLINIC, "u1", "tem turma?", "m1"))
    await hook(dm(COURSES, "u2", "tem turma?", "m2"))
    expect(calls[0][0].content).not.toContain("turmas de março")
    expect(calls[0][0].content).not.toContain("REGRA CURSOS")
    expect(calls[1][0].content).toContain("turmas de março")
    expect(calls[1][0].content).toContain("REGRA CURSOS")
  })

  it("deleting an agent leaves its accounts without AI; the last agent cannot be deleted", async () => {
    await setAccountAgent(db, userId, coursesAcc, coursesAgent)
    await addLesson(db, userId, { kind: "rule", answer: "x" }, coursesAgent)
    expect(await deleteAgent(db, userId, coursesAgent)).toBe("ok")
    expect((await db.query(`select 1 from ai_lessons`)).length).toBe(0)
    const [acc] = await db.query<{ ai_agent_id: string | null }>(`select ai_agent_id from ig_accounts where id = $1`, [coursesAcc])
    expect(acc.ai_agent_id).toBeNull()
    expect(await deleteAgent(db, userId, clinicAgent)).toBe("last")
  })

  it("a new agent can start as a copy of another's settings, turned off", async () => {
    const copy = await createAgent(db, userId, "  Cópia  ", coursesAgent)
    const s = await getAiSettings(db, userId, copy)
    expect(s.knowledge).toBe("BASE CURSOS: botox 2 dias")
    expect(s.whatsappNumber).toBe("5511988887777")
    expect(s.enabled).toBe(false)
    expect((await listAgents(db, userId)).at(-1)?.name).toBe("Cópia")
  })

  it("does not reach another user's agents or accounts", async () => {
    const [other] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('outro@x.com', 'x') returning id`)
    expect(await ownAgent(db, other.id, clinicAgent)).toBeNull()
    expect(await setAccountAgent(db, other.id, clinicAcc, null)).toBe(false)
    expect(await setAccountAgent(db, userId, clinicAcc, await firstAgentId(db, other.id))).toBe(false)
    expect(await setAiEnabled(db, other.id, false, clinicAgent)).toBe(false)
    expect(await saveAgentSettings(db, other.id, clinicAgent, { ...BASE, knowledge: "hack" })).toBe(false)
  })

  it("a lesson written without an agent (the running version during a preview) goes to the first agent", async () => {
    await db.query(`insert into ai_lessons (user_id, kind, answer) values ($1, 'rule', 'antiga')`, [userId])
    expect((await listLessons(db, userId, { agentId: clinicAgent })).map((l) => l.answer)).toEqual(["antiga"])
  })
})

describe("migration 0012: what exists becomes the first agent", () => {
  it("moves settings, lessons, triggers and accounts to the 'Agente principal'", async () => {
    const db = await openDb({ pgliteDir: "memory://", url: "" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    // the state before 0012: everything per user, no agents yet
    await db.query(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, '1', 'clinica', $2, now())`,
      [u.id, encrypt("tok", KEY)],
    )
    await db.query(
      `insert into ai_settings (user_id, enabled, model, knowledge, tone, whatsapp_number, answer_all, monthly_budget_usd)
       values ($1, true, 'openrouter/free', 'BASE ANTIGA', 'simpática', '5511999990000', false, 7)`,
      [u.id],
    )
    await db.query(`insert into ai_lessons (user_id, kind, answer) values ($1, 'rule', 'regra antiga')`, [u.id])
    await db.query(`insert into ai_triggers (user_id, kind, instruction) values ($1, 'story_reply', 'story antigo')`, [u.id])
    expect((await db.query(`select 1 from ai_agents`)).length).toBe(0)

    await db.exec(readFileSync(path.join(process.cwd(), "db/migrations/0012_ai_agents.sql"), "utf8"))

    const agents = await listAgents(db, u.id)
    expect(agents.map((a) => [a.name, a.enabled, a.accounts.map((x) => x.username)])).toEqual([["Agente principal", true, ["clinica"]]])
    const s = await getAiSettings(db, u.id, agents[0].id)
    expect([s.knowledge, s.tone, s.whatsappNumber, s.answerAll, s.monthlyBudgetUsd, s.model]).toEqual([
      "BASE ANTIGA",
      "simpática",
      "5511999990000",
      false,
      7,
      "openrouter/free",
    ])
    expect((await listLessons(db, u.id, { agentId: agents[0].id })).map((l) => l.answer)).toEqual(["regra antiga"])
    expect((await listTriggers(db, u.id, agents[0].id)).map((t) => t.instruction)).toEqual(["story antigo"])
    // running it again changes nothing
    await db.exec(readFileSync(path.join(process.cwd(), "db/migrations/0012_ai_agents.sql"), "utf8"))
    expect(await listAgents(db, u.id)).toHaveLength(1)
  })
})
