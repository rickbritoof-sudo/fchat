import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-catalog"

describe("coordinator API: catalog and contact fields", () => {
  let db: Db
  let owner: string
  let ana: string
  let other: string
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const user = async (email: string) => (await db.query<{ id: string }>(`insert into users (email, password_hash) values ($1, 'x') returning id`, [email]))[0].id
    owner = await user("dona@x.com")
    const u2 = await user("outra@x.com")
    const account = async (uid: string, ig: string) =>
      (await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, $3, now() + interval '60 days') returning id`,
        [uid, ig, encrypt("t", KEY)],
      ))[0].id
    const contact = async (acc: string) => (await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, 'u1', 'x') returning id`, [acc]))[0].id
    ana = await contact(await account(owner, "ig-1"))
    other = await contact(await account(u2, "ig-2"))
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code

  it("reads the catalog", async () => {
    const r = await call("GET", "/catalog")
    expect(r.status).toBe(200)
    expect(Array.isArray(b(r).fields)).toBe(true)
    expect(b(r).tagColors).toContain("blue")
  })

  it("sets a contact field only with the owner's yes, and clears it", async () => {
    const f = b(await call("GET", "/catalog")).fields[0].key as string
    expect(code(await call("POST", `/contacts/${ana}/field`, { key: f, value: "x" }))).toBe("owner_confirmation_required")
    const ok = await call("POST", `/contacts/${ana}/field`, { key: f, value: "Maria", confirmedByOwner: true })
    expect(ok.status).toBe(200)
    expect(b(ok).value).toBe("Maria")
    expect(b(await call("POST", `/contacts/${ana}/field`, { key: f, value: "", confirmedByOwner: true })).value).toBeNull()
    expect(code(await call("POST", `/contacts/${ana}/field`, { key: "nao-existe", value: "x", confirmedByOwner: true }))).toBe("validation")
    expect(code(await call("POST", `/contacts/${other}/field`, { key: f, value: "x", confirmedByOwner: true }))).toBe("forbidden")
  })

  it("creates, colors, renames and deletes tags; creating is free, the rest needs the owner", async () => {
    expect((await call("POST", "/catalog/tags", { name: "Lead quente" })).status).toBe(201)
    expect(code(await call("PATCH", "/catalog/tags", { name: "Lead quente", color: "red" }))).toBe("owner_confirmation_required")
    expect((await call("PATCH", "/catalog/tags", { name: "Lead quente", color: "red", confirmedByOwner: true })).status).toBe(200)
    const renamed = await call("PATCH", "/catalog/tags", { name: "Lead quente", rename: "Quente", confirmedByOwner: true })
    expect(b(renamed).name).toBeTruthy()
    const tags = b(await call("GET", "/catalog")).tags as { name: string; color: string | null }[]
    expect(tags.find((t) => t.name === b(renamed).name)?.color).toBe("red")
    expect(code(await call("PATCH", "/catalog/tags", { name: "Quente", color: "pink", confirmedByOwner: true }))).toBe("validation")
    expect(code(await call("DELETE", "/catalog/tags", { name: "Quente" }))).toBe("owner_confirmation_required")
    expect((await call("DELETE", "/catalog/tags", { name: "Quente", confirmedByOwner: true })).status).toBe(200)
    expect(code(await call("DELETE", "/catalog/tags", { name: "Quente", confirmedByOwner: true }))).toBe("not_found")
  })

  it("creates, renames and deletes a custom field", async () => {
    const created = await call("POST", "/catalog/fields", { label: "Procedimento", type: "choice", options: ["Botox", "Facetas"] })
    expect(created.status).toBe(201)
    expect(code(await call("POST", "/catalog/fields", { label: "Procedimento" }))).toBe("exists")
    expect(code(await call("POST", "/catalog/fields", { label: "Tipo", type: "choice", options: ["a"] }))).toBe("validation")
    const key = (b(created).fields as { key: string; label: string }[]).find((f) => f.label === "Procedimento")!.key
    expect(code(await call("PATCH", "/catalog/fields", { key, label: "Interesse" }))).toBe("owner_confirmation_required")
    expect(b(await call("PATCH", "/catalog/fields", { key, label: "Interesse", confirmedByOwner: true })).label).toBe("Interesse")
    expect(code(await call("POST", `/contacts/${ana}/field`, { key, value: "Peeling", confirmedByOwner: true }))).toBe("validation")
    expect(b(await call("POST", `/contacts/${ana}/field`, { key, value: "botox", confirmedByOwner: true })).value).toBe("Botox")
    expect(code(await call("DELETE", "/catalog/fields", { key }))).toBe("owner_confirmation_required")
    expect((await call("DELETE", "/catalog/fields", { key, confirmedByOwner: true })).status).toBe(200)
  })

  it("creates and deletes a segment", async () => {
    expect(code(await call("POST", "/catalog/segments", { name: "S", filter: {} }))).toBe("validation")
    const made = await call("POST", "/catalog/segments", { name: "Com e-mail", filter: { email: true } })
    expect(made.status).toBe(201)
    expect(code(await call("POST", "/catalog/segments", { name: "com e-mail", filter: { email: true } }))).toBe("exists")
    const id = (b(made).segments as { id: string }[])[0].id
    expect(code(await call("DELETE", "/catalog/segments", { id }))).toBe("owner_confirmation_required")
    expect((await call("DELETE", "/catalog/segments", { id, confirmedByOwner: true })).status).toBe(200)
  })

  it("a read-only key cannot write", async () => {
    const k = await createKey(db, owner, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    const auth = `Bearer ${k.value}`
    expect(code(await call("POST", "/catalog/tags", { name: "x" }, auth))).toBe("read_only_key")
    expect((await call("GET", "/catalog", undefined, auth)).status).toBe(200)
  })
})
