import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-reports"

describe("coordinator API: weekly and monthly reports", () => {
  let db: Db
  let acc: string
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    acc = (await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-1', 'sares', $2, now() + interval '60 days') returning id`,
      [u.id, encrypt("t", KEY)],
    ))[0].id
    const [c] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, 'a', 'ana') returning id`, [acc])
    await db.query(`insert into messages (contact_id, direction, kind, body) values ($1, 'in', 'text', '{}')`, [c.id])
  })

  const get = (path: string, query = "") =>
    handleCoordinator(deps, { method: "GET", path: path.split("/").filter(Boolean), query: new URLSearchParams(query), body: undefined, authorization: `Bearer ${SECRET}` })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

  it("weekly: 7 days, the week before, and the change per account", async () => {
    const r = await get("/report/weekly")
    expect(r.status).toBe(200)
    const days = (Date.parse(b(r).period.to) - Date.parse(b(r).period.from)) / 86400000
    expect(Math.round(days)).toBe(7)
    expect(b(r).previousPeriod.to).toBe(b(r).period.from)
    expect(b(r).accounts[0]).toMatchObject({ accountId: acc, username: "sares" })
    expect(b(r).accounts[0].conversations).toBe(1)
    expect(b(r).accounts[0].changePct.conversations).toBeNull()
  })

  it("monthly: this month by default, or a chosen one", async () => {
    expect(b(await get("/report/monthly")).label).toMatch(/^month \d{4}-\d{2}/)
    const old = await get("/report/monthly", "month=2026-01")
    expect(b(old).label).toBe("month 2026-01")
    expect(b(old).accounts[0].conversations).toBe(0)
  })

  it("validates the dates and the account", async () => {
    expect(b(await get("/report/weekly", "date=ontem")).error.code).toBe("validation")
    expect(b(await get("/report/monthly", "month=2026-13")).error.code).toBe("validation")
    expect(b(await get("/report/weekly", "accountId=x")).error.code).toBe("validation")
    expect(b(await get("/report/weekly", "accountId=00000000-0000-0000-0000-000000000000")).error.code).toBe("not_found")
  })
})
