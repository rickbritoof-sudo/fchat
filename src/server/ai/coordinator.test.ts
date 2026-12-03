import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "../coordinator"
import type { AiClient, ChatMessage } from "./openrouter"
import { saveApiKey } from "./settings"
import { firstAgentId } from "./agents"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-123"
const AUTH = `Bearer ${SECRET}`

function fakeAi() {
  const calls: ChatMessage[][] = []
  const ai: AiClient = {
    async chat({ messages, models }) {
      calls.push(messages)
      return { text: "A limpeza custa R$ 150.", model: models[0], promptTokens: 1, completionTokens: 1, costUsd: 0.001 }
    },
  } as AiClient
  return { ai, calls }
}

describe("coordinator API", () => {
  let db: Db
  let userId: string
  let agentId: string
  let ai: ReturnType<typeof fakeAi>
  let deps: CoordinatorDeps

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ai = fakeAi()
    deps = { db, secret: SECRET, ai: ai.ai, encKey: KEY, version: "test", limiter: new RateLimiter() }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    agentId = await firstAgentId(db, userId)
    await db.query(`update ai_agents set business_name = 'Clínica Sares', knowledge = 'Limpeza R$ 150', enabled = true where id = $1`, [agentId])
    await db.query(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
       values ($1, '17841400000000077', 'clinica', $2, now() + interval '60 days')`,
      [userId, encrypt("tok", KEY)],
    )
    await saveApiKey(db, userId, "sk-or-v1-x", KEY)
  })

  const call = (method: string, path: string, opts: { body?: unknown; auth?: string | null; query?: string } = {}) =>
    handleCoordinator(deps, {
      method,
      path: path.split("/").filter(Boolean),
      query: new URLSearchParams(opts.query ?? ""),
      body: opts.body,
      authorization: opts.auth === undefined ? AUTH : opts.auth,
    })
  const errCode = (r: { body: unknown }) => (r.body as { error: { code: string } }).error.code

  describe("auth", () => {
    it("no secret configured: 503 and nothing is read", async () => {
      deps.secret = undefined
      const r = await call("GET", "/health")
      expect(r.status).toBe(503)
      expect(errCode(r)).toBe("coordinator_not_configured")
      // not even with a header that looks right
      expect((await call("GET", "/health", { auth: "Bearer " })).status).toBe(503)
    })

    it("missing or wrong secret: 401", async () => {
      expect((await call("GET", "/health", { auth: null })).status).toBe(401)
      const r = await call("GET", "/health", { auth: "Bearer nope" })
      expect(r.status).toBe(401)
      expect(errCode(r)).toBe("unauthorized")
      expect((await call("GET", "/health", { auth: SECRET })).status).toBe(401) // without "Bearer "
    })

    it("an agent that is not the owner's: 403; one that does not exist: 404", async () => {
      const [other] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('outro@x.com', 'x') returning id`)
      const otherAgent = await firstAgentId(db, other.id)
      const r = await call("GET", `/agents/${otherAgent}`)
      expect(r.status).toBe(403)
      expect(errCode(r)).toBe("forbidden")
      expect((await call("GET", `/agents/${otherAgent}/lessons`)).status).toBe(403)
      expect((await call("POST", "/simulate", { body: { agentId: otherAgent, message: "oi" } })).status).toBe(403)
      expect((await call("GET", "/agents/00000000-0000-0000-0000-000000000000")).status).toBe(404)
      expect((await call("GET", "/agents/nao-e-id")).status).toBe(404)
    })

    it("rate limit: 429 with Retry-After", async () => {
      deps.limiter = new RateLimiter(2)
      deps.now = () => new Date("2026-12-03T12:00:00Z")
      await call("GET", "/health")
      await call("GET", "/health")
      const r = await call("GET", "/health")
      expect(r.status).toBe(429)
      expect(errCode(r)).toBe("rate_limited")
      expect(Number(r.headers?.["Retry-After"])).toBeGreaterThan(0)
    })

    it("unknown endpoint is 404; writes that are not in v1 are 404/405", async () => {
      expect((await call("GET", "/nada")).status).toBe(404)
      expect((await call("POST", "/lessons", { body: {} })).status).toBe(404)
      expect((await call("DELETE", "/agents")).status).toBe(405)
    })
  })

  describe("reads", () => {
    it("health shows the state without any key", async () => {
      const r = await call("GET", "/health")
      expect(r.status).toBe(200)
      const b = r.body as Record<string, unknown>
      expect(b).toMatchObject({ ok: true, version: "test", agents: 1, accountsConnected: 1, aiEnabled: true, hasKey: true })
      const text = JSON.stringify(r.body)
      expect(text).not.toContain("sk-or-v1-x")
      expect(text).not.toContain("api_key_enc")
    })

    it("agents and one agent (with its base, without the key)", async () => {
      const list = (await call("GET", "/agents")).body as { agents: { id: string; accounts: unknown[] }[] }
      expect(list.agents).toHaveLength(1)
      expect(list.agents[0].accounts).toHaveLength(1)
      const r = await call("GET", `/agents/${agentId}`)
      expect(r.body).toMatchObject({ ok: true, id: agentId, businessName: "Clínica Sares", knowledge: "Limpeza R$ 150", hasKey: true })
      expect(JSON.stringify(r.body)).not.toContain("sk-or-v1-x")
    })

    it("lessons: filter by enabled and limit", async () => {
      await db.query(`insert into ai_lessons (user_id, agent_id, kind, answer, enabled) values ($1, $2, 'rule', 'A', true), ($1, $2, 'rule', 'B', false)`, [userId, agentId])
      const all = (await call("GET", `/agents/${agentId}/lessons`)).body as { lessons: { answer: string }[] }
      expect(all.lessons).toHaveLength(2)
      const on = (await call("GET", `/agents/${agentId}/lessons`, { query: "enabled=true" })).body as { lessons: { answer: string }[] }
      expect(on.lessons.map((l) => l.answer)).toEqual(["A"])
      const off = (await call("GET", `/agents/${agentId}/lessons`, { query: "enabled=false" })).body as { lessons: { answer: string }[] }
      expect(off.lessons.map((l) => l.answer)).toEqual(["B"])
      expect((await call("GET", `/agents/${agentId}/lessons`, { query: "enabled=talvez" })).status).toBe(422)
    })

    it("inbox and one contact, with tags and fields", async () => {
      const [acc] = await db.query<{ id: string }>(`select id from ig_accounts where user_id = $1`, [userId])
      const [c] = await db.query<{ id: string }>(
        `insert into contacts (ig_account_id, igsid, username, name, last_message_at, ai_mode, ai_handoff_reason, ai_handoff_at)
         values ($1, 'u1', 'maria', 'Maria', now(), 'human', 'complaint', now()) returning id`,
        [acc.id],
      )
      await db.query(`insert into messages (contact_id, direction, kind, body) values ($1, 'in', 'text', '{"text":"oi, tudo bem?"}')`, [c.id])
      const r = (await call("GET", "/inbox")).body as { counts: { open: number; handoff: number }; conversations: { username: string }[] }
      expect(r.counts).toMatchObject({ open: 1, handoff: 1 })
      expect(r.conversations[0].username).toBe("maria")
      expect(((await call("GET", "/inbox", { query: "folder=handoff" })).body as { conversations: unknown[] }).conversations).toHaveLength(1)
      expect((await call("GET", "/inbox", { query: "folder=xyz" })).status).toBe(422)

      const d = (await call("GET", `/inbox/${c.id}`)).body as { contact: { username: string }; timeline: { text?: string }[] }
      expect(d.contact.username).toBe("maria")
      expect(d.timeline[0].text).toBe("oi, tudo bem?")
      expect((await call("GET", "/inbox/00000000-0000-0000-0000-000000000000")).status).toBe(404)
    })

    it("daily report counts handoffs and spend of the day", async () => {
      const [acc] = await db.query<{ id: string }>(`select id from ig_accounts where user_id = $1`, [userId])
      await db.query(
        `insert into contacts (ig_account_id, igsid, username, last_message_at, ai_mode, ai_handoff_reason, ai_handoff_at)
         values ($1, 'u1', 'maria', now(), 'human', 'urgent', now())`,
        [acc.id],
      )
      await db.query(`insert into ai_usage (user_id, source, model, cost_usd) values ($1, 'dm', 'm', 0.5)`, [userId])
      const r = (await call("GET", "/report/daily")).body as {
        counts: { handoff: number }
        conversationsToday: number
        handoffs: { reason: string }[]
        spendTodayUsd: number
        spendMonthUsd: number
      }
      expect(r.counts.handoff).toBe(1)
      expect(r.conversationsToday).toBe(1)
      expect(r.handoffs[0].reason).toBe("urgent")
      expect(r.spendTodayUsd).toBeCloseTo(0.5)
      expect(r.spendMonthUsd).toBeCloseTo(0.5)
      const past = (await call("GET", "/report/daily", { query: "date=2020-01-01" })).body as { conversationsToday: number; spendTodayUsd: number }
      expect(past).toMatchObject({ conversationsToday: 0, spendTodayUsd: 0 })
      expect((await call("GET", "/report/daily", { query: "date=ontem" })).status).toBe(422)
    })
  })

  describe("simulate", () => {
    it("answers with the agent and sends nothing: no message is stored, only simulator usage", async () => {
      const r = await call("POST", "/simulate", { body: { agentId, message: "quanto custa a limpeza?", history: [{ role: "user", text: "oi" }] } })
      expect(r.status).toBe(200)
      expect(r.body).toMatchObject({ ok: true, kind: "reply", text: "A limpeza custa R$ 150." })
      expect(ai.calls).toHaveLength(1)
      expect(await db.query(`select 1 from messages`)).toHaveLength(0)
      expect(await db.query(`select 1 from contacts`)).toHaveLength(0)
      const usage = await db.query<{ source: string }>(`select source from ai_usage`)
      expect(usage.map((u) => u.source)).toEqual(["simulator"])
    })

    it("a fixed rule hands off before the model and costs nothing", async () => {
      const r = await call("POST", "/simulate", { body: { message: "quero falar com uma pessoa" } })
      expect(r.body).toMatchObject({ ok: true, kind: "handoff", costUsd: 0 })
      expect(ai.calls).toHaveLength(0)
    })

    it("no key: 503 unavailable and the model is not called", async () => {
      await saveApiKey(db, userId, "", KEY)
      const r = await call("POST", "/simulate", { body: { message: "quanto custa?" } })
      expect(r.status).toBe(503)
      expect(errCode(r)).toBe("unavailable")
      expect(ai.calls).toHaveLength(0)
    })

    it("validates the body", async () => {
      expect((await call("POST", "/simulate", { body: null })).status).toBe(422)
      expect((await call("POST", "/simulate", { body: { message: "" } })).status).toBe(422)
      expect((await call("POST", "/simulate", { body: { message: "oi", as: "voz" } })).status).toBe(422)
      expect((await call("POST", "/simulate", { body: { message: "oi", history: "x" } })).status).toBe(422)
    })

    it("a draft lesson (enabled = false) does not reach the prompt; an enabled one does", async () => {
      await db.query(
        `insert into ai_lessons (user_id, agent_id, kind, answer, enabled) values ($1, $2, 'rule', 'RASCUNHO-NAO-DEVE-APARECER', false), ($1, $2, 'rule', 'REGRA-ATIVA-OK', true)`,
        [userId, agentId],
      )
      await call("POST", "/simulate", { body: { agentId, message: "quanto custa a limpeza?" } })
      const system = ai.calls[0][0].content
      expect(system).toContain("REGRA-ATIVA-OK")
      expect(system).not.toContain("RASCUNHO-NAO-DEVE-APARECER")
    })
  })
})
