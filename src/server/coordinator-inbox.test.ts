import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-inbox"

describe("coordinator API: conversation state", () => {
  let db: Db
  let ana: string
  let owner: string
  let other: string
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const user = async (email: string) => (await db.query<{ id: string }>(`insert into users (email, password_hash) values ($1, 'x') returning id`, [email]))[0].id
    const u = await user("dona@x.com")
    owner = u
    const u2 = await user("outra@x.com")
    const account = async (uid: string, ig: string) =>
      (await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, $3, now() + interval '60 days') returning id`,
        [uid, ig, encrypt("t", KEY)],
      ))[0].id
    const contact = async (acc: string) =>
      (await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username, unread_count) values ($1, 'u1', 'x', 3) returning id`, [acc]))[0].id
    ana = await contact(await account(u, "ig-1"))
    other = await contact(await account(u2, "ig-2"))
  })

  const call = (path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method: "POST", path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

  it("marks read, closes, stars and sets a reminder, and logs it", async () => {
    const r = await call(`/inbox/${ana}/state`, { read: true, status: "closed", starred: true, remindInHours: 24 })
    expect(r.status).toBe(200)
    expect(b(r).state).toMatchObject({ unread: 0, status: "closed", starred: true, aiMode: expect.any(String) })
    expect(b(r).state.remindAt).toBeTruthy()
    const r2 = await call(`/inbox/${ana}/state`, { status: "open", starred: false, remindInHours: null })
    expect(b(r2).state).toMatchObject({ status: "open", starred: false, remindAt: null })
    const log = await db.query(`select 1 from coordinator_audit where action = 'inbox.state'`)
    expect(log).toHaveLength(2)
  })

  it("keeps the conversation with the team without asking, but giving it back to the AI needs the owner", async () => {
    expect(b(await call(`/inbox/${ana}/state`, { aiMode: "human" })).state.aiMode).toBe("human")
    expect(b(await call(`/inbox/${ana}/state`, { aiMode: "auto" })).error.code).toBe("owner_confirmation_required")
    expect(b(await call(`/inbox/${ana}/state`, { aiMode: "auto", confirmedByOwner: true })).state.aiMode).toBe("auto")
  })

  it("validates, and does not touch another owner's contact", async () => {
    expect(b(await call(`/inbox/${ana}/state`, {})).error.code).toBe("validation")
    expect(b(await call(`/inbox/${ana}/state`, { status: "x" })).error.code).toBe("validation")
    expect(b(await call(`/inbox/${ana}/state`, { remindInHours: 9999 })).error.code).toBe("validation")
    expect(b(await call(`/inbox/${ana}/state`, { foo: 1 })).error.code).toBe("validation")
    expect(b(await call(`/inbox/${other}/state`, { read: true })).error.code).toBe("forbidden")
  })

  it("a read-only key cannot change it", async () => {
    const k = await createKey(db, owner, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    const r = await call(`/inbox/${ana}/state`, { read: true }, `Bearer ${k.value}`)
    expect(b(r).error.code).toBe("read_only_key")
  })
})
