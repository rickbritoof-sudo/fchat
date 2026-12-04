import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { firstAgentId } from "./ai/agents"
import { createKey } from "./coordinator-keys"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-b"

describe("coordinator API, phase B (agents and links)", () => {
  let db: Db
  let userId: string
  let agentId: string
  let accId: string
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    agentId = await firstAgentId(db, userId)
    await db.query(`update ai_agents set knowledge = 'Base da Sares' where id = $1`, [agentId])
    ;[{ id: accId }] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, ai_agent_id)
       values ($1, 'ig-1', 'rick.10x', $2, now() + interval '60 days', $3) returning id`,
      [userId, encrypt("t", KEY), agentId],
    )
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code
  const auditRows = () => db.query<{ action: string; key_name: string; confirmed_by_owner: boolean; before: unknown; after: unknown }>(`select * from coordinator_audit order by created_at`)

  it("creates an agent from scratch, turned off, and logs it", async () => {
    const r = await call("POST", "/agents", { name: "Agente Cursos", businessName: "Sares Class", tone: "acolhedor", learningMode: "manual" })
    expect(r.status).toBe(201)
    const ag = b(r).agent
    expect(ag).toMatchObject({ name: "Agente Cursos", enabled: false, businessName: "Sares Class", tone: "acolhedor", knowledge: "", learningMode: "manual", accounts: [] })
    const [a] = await auditRows()
    expect(a).toMatchObject({ action: "agent.create", key_name: "env", confirmed_by_owner: false })
  })

  it("create: validates, refuses shared settings and turning on at birth", async () => {
    expect(code(await call("POST", "/agents", {}))).toBe("validation")
    expect(code(await call("POST", "/agents", { name: "X", model: "gpt" }))).toBe("shared_setting")
    expect(code(await call("POST", "/agents", { name: "X", enabled: true, confirmedByOwner: true }))).toBe("validation")
    expect(code(await call("POST", "/agents", { name: "X", tone: "a".repeat(1001) }))).toBe("validation")
    expect(code(await call("POST", "/agents", { name: "X", nope: 1 }))).toBe("validation")
    expect(code(await call("POST", "/agents", { name: "X", learningMode: "auto" }))).toBe("owner_confirmation_required")
    expect(code(await call("POST", "/agents", { name: "X", whatsappNumber: "123" }))).toBe("validation")
    for (let i = 0; i < 9; i++) expect((await call("POST", "/agents", { name: `A${i}` })).status).toBe(201)
    expect(code(await call("POST", "/agents", { name: "Demais" }))).toBe("limit")
  })

  it("edits an agent; turning on and self-learning need the owner's yes; the log keeps before and after", async () => {
    const r = await call("PATCH", `/agents/${agentId}`, { tone: "direto", maxReplies: 5 })
    expect(r.status).toBe(200)
    expect(b(r).agent).toMatchObject({ tone: "direto", maxReplies: 5 })
    expect(code(await call("PATCH", `/agents/${agentId}`, { enabled: true }))).toBe("owner_confirmation_required")
    expect(code(await call("PATCH", `/agents/${agentId}`, { learningMode: "semi" }))).toBe("owner_confirmation_required")
    expect((await call("PATCH", `/agents/${agentId}`, { enabled: true, learningMode: "semi", confirmedByOwner: true })).status).toBe(200)
    // turning off needs no confirmation
    expect((await call("PATCH", `/agents/${agentId}`, { enabled: false })).status).toBe(200)
    const rows = await auditRows()
    expect(rows.map((x) => x.action)).toEqual(["agent.update", "agent.update", "agent.update"])
    expect(rows[1]).toMatchObject({ confirmed_by_owner: true, before: { enabled: false, learningMode: "manual" }, after: { enabled: true, learningMode: "semi" } })
    // the knowledge base is not copied into the log
    expect(JSON.stringify(rows)).not.toContain("Base da Sares")
    expect(code(await call("PATCH", `/agents/${agentId}`, {}))).toBe("validation")
    expect(code(await call("PATCH", `/agents/${agentId}`, { monthlyBudgetUsd: 50 }))).toBe("shared_setting")
  })

  it("answering every comment in public needs the owner's yes; turning it off does not", async () => {
    expect(code(await call("PATCH", `/agents/${agentId}`, { answerComments: true }))).toBe("owner_confirmation_required")
    const r = await call("PATCH", `/agents/${agentId}`, { answerComments: true, confirmedByOwner: true })
    expect(b(r).agent.answerComments).toBe(true)
    expect(b(await call("PATCH", `/agents/${agentId}`, { answerComments: false })).agent.answerComments).toBe(false)
  })

  it("deletes only with the owner's yes and never the last agent; its accounts are left without AI", async () => {
    expect(code(await call("DELETE", `/agents/${agentId}`, { confirmedByOwner: true }))).toBe("last_agent")
    const other = b(await call("POST", "/agents", { name: "Outro" })).agent.id
    await db.query(`update ig_accounts set ai_agent_id = $2 where id = $1`, [accId, other])
    expect(code(await call("DELETE", `/agents/${other}`))).toBe("owner_confirmation_required")
    const r = await call("DELETE", `/agents/${other}`, { confirmedByOwner: true })
    expect(b(r)).toMatchObject({ deleted: true, accountsLeftWithoutAi: [{ id: accId, username: "rick.10x" }] })
    const [acc] = await db.query<{ ai_agent_id: string | null }>(`select ai_agent_id from ig_accounts where id = $1`, [accId])
    expect(acc.ai_agent_id).toBeNull()
  })

  it("link and unlink: owner's yes, one agent per account, moving needs replace", async () => {
    const other = b(await call("POST", "/agents", { name: "Sares" })).agent.id
    expect(code(await call("POST", `/agents/${other}/link`, { accountId: accId }))).toBe("owner_confirmation_required")
    expect(code(await call("POST", `/agents/${other}/link`, { accountId: accId, confirmedByOwner: true }))).toBe("account_linked_elsewhere")
    const r = await call("POST", `/agents/${other}/link`, { accountId: accId, confirmedByOwner: true, replace: true })
    expect(b(r)).toMatchObject({ changed: true, agentId: other, previousAgentId: agentId })
    expect(code(await call("POST", `/agents/${agentId}/unlink`, { accountId: accId, confirmedByOwner: true }))).toBe("not_linked")
    expect((await call("POST", `/agents/${other}/unlink`, { accountId: accId, confirmedByOwner: true })).status).toBe(200)
    const rows = await auditRows()
    expect(rows.slice(-2).map((x) => x.action)).toEqual(["agent.link", "agent.unlink"])
    expect(code(await call("POST", `/agents/${other}/link`, { confirmedByOwner: true }))).toBe("validation")
  })

  it("another owner's agent or account: 403; a read key cannot write; the key name goes to the log", async () => {
    const [o] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    const otherAgent = await firstAgentId(db, o.id)
    expect((await call("PATCH", `/agents/${otherAgent}`, { tone: "x" })).status).toBe(403)
    const [oacc] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-o', 'o', $2, now()) returning id`,
      [o.id, encrypt("t", KEY)],
    )
    expect((await call("POST", `/agents/${agentId}/link`, { accountId: oacc.id, confirmedByOwner: true })).status).toBe(403)
    const read = await createKey(db, userId, { name: "muse-leitura", scope: "read" })
    const write = await createKey(db, userId, { name: "muse", scope: "write" })
    if (!read.ok || !write.ok) throw new Error("keys")
    expect(code(await call("POST", "/agents", { name: "X" }, `Bearer ${read.value}`))).toBe("read_only_key")
    expect((await call("PATCH", `/agents/${agentId}`, { tone: "y" }, `Bearer ${write.value}`)).status).toBe(200)
    const rows = await auditRows()
    expect(rows.at(-1)).toMatchObject({ key_name: "muse" })
  })
})
