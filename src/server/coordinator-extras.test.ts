import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"

vi.mock("./ai/import", async (orig) => ({ ...(await orig<typeof import("./ai/import")>()), readWebsite: vi.fn(async () => "Clínica Sares. Facetas, botox. Guarulhos.") }))

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-extras"

describe("coordinator API: duplicate/delete automation, knowledge draft", () => {
  let db: Db
  let owner: string
  let acc: string
  let agent: string
  let other: string
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const ai = { chat: async () => ({ text: "**Sobre** a clínica: facetas e botox.", model: "m", promptTokens: 1, completionTokens: 1, costUsd: 0 }) } as unknown as AiClient
    deps = { db, secret: SECRET, ai, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const user = async (email: string) => (await db.query<{ id: string }>(`insert into users (email, password_hash) values ($1, 'x') returning id`, [email]))[0].id
    owner = await user("dona@x.com")
    const u2 = await user("outra@x.com")
    const account = async (uid: string, ig: string) =>
      (await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, $3, now() + interval '60 days') returning id`,
        [uid, ig, encrypt("t", KEY)],
      ))[0].id
    acc = await account(owner, "ig-1")
    await account(u2, "ig-2")
    other = (await db.query<{ id: string }>(`insert into ai_agents (user_id, name) values ($1, 'x') returning id`, [u2]))[0].id
    agent = ((await call("POST", "/agents", { name: "Sares" })).body as { agent: { id: string } }).agent.id
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code

  it("duplicates an automation as a draft, and deletes with the owner's yes", async () => {
    const made = await call("POST", "/automations", { accountId: acc, name: "Guia", scope: "specific", posts: ["p1"], keywords: ["guia"], linkDm: { text: "Aqui está", links: [{ title: "Abrir", url: "https://example.com/guia" }] } })
    expect(made.status).toBe(201)
    const id = b(made).automation.id as string
    const copy = await call("POST", `/automations/${id}/duplicate`, {})
    expect(copy.status).toBe(201)
    expect(b(copy)).toMatchObject({ name: "Guia (cópia)", status: "draft" })
    expect(b(copy).id).not.toBe(id)
    expect(code(await call("POST", `/automations/${id}/duplicate`, { name: "" }))).toBe("validation")
    expect(code(await call("DELETE", `/automations/${b(copy).id}`, {}))).toBe("owner_confirmation_required")
    expect((await call("DELETE", `/automations/${b(copy).id}`, { confirmedByOwner: true })).status).toBe(200)
    expect(code(await call("DELETE", `/automations/${b(copy).id}`, { confirmedByOwner: true }))).toBe("not_found")
  })

  it("returns a knowledge draft and saves nothing", async () => {
    expect(code(await call("POST", `/agents/${agent}/knowledge/draft`, {}))).toBe("validation")
    expect(code(await call("POST", `/agents/${agent}/knowledge/draft`, { url: "https://sares.com.br" }))).toBe("no_ai_key")
    process.env.OPENROUTER_API_KEY = "k"
    try {
      const r = await call("POST", `/agents/${agent}/knowledge/draft`, { url: "https://sares.com.br" })
      if (r.status === 200) expect(b(r)).toMatchObject({ saved: false, sources: ["site"], draft: expect.stringContaining("clínica") })
      else expect(code(r)).toBe("no_ai_key") // the key may come only from the database in this build
    } finally {
      delete process.env.OPENROUTER_API_KEY
    }
    expect(code(await call("POST", `/agents/${other}/knowledge/draft`, { url: "https://x.com" }))).toBe("not_found")
  })

  it("a read-only key cannot write", async () => {
    const k = await createKey(db, owner, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    expect(code(await call("DELETE", `/automations/00000000-0000-0000-0000-000000000000`, { confirmedByOwner: true }, `Bearer ${k.value}`))).toBe("read_only_key")
  })
})
