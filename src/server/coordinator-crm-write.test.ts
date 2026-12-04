import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"
import { ensurePipeline } from "./crm"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-e2"

describe("coordinator API, phase E writing (card and tags)", () => {
  let db: Db
  let userId: string
  let acc1: string
  let acc2: string
  let ana: string
  let bia: string
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    const account = async (ig: string) =>
      (
        await db.query<{ id: string }>(
          `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, $3, now() + interval '60 days') returning id`,
          [userId, ig, encrypt("t", KEY)],
        )
      )[0].id
    acc1 = await account("ig-1")
    acc2 = await account("ig-2")
    const contact = async (acc: string, name: string) =>
      (await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, 'u1', $2) returning id`, [acc, name]))[0].id
    ana = await contact(acc1, "ana")
    bia = await contact(acc2, "bia")
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code
  const stage = async (acc: string, name: string) => (await ensurePipeline(db, acc)).stages.find((s) => s.name === name)!.id

  it("moves a card only with the owner's yes, and logs it", async () => {
    const qualified = await stage(acc1, "Qualificado")
    expect(code(await call("POST", `/contacts/${ana}/card`, { stageId: qualified }))).toBe("owner_confirmation_required")
    const r = await call("POST", `/contacts/${ana}/card`, { stageId: qualified, confirmedByOwner: true })
    expect(r.status).toBe(200)
    expect(b(r).card).toMatchObject({ stage: "Qualificado", status: "open" })
    const [a] = await db.query(`select action, before, after, confirmed_by_owner from coordinator_audit`)
    expect(a).toMatchObject({ action: "card.move", before: { stage: "Novo" }, after: { stage: "Qualificado" }, confirmed_by_owner: true })
    const [act] = await db.query<{ by: string }>(`select by from crm_deal_activities where kind = 'moved'`)
    expect(act.by).toBe("human")
  })

  it("lost needs a reason; another account's stage is not found; a stale read is refused", async () => {
    const lost = await stage(acc1, "Perdido")
    expect(code(await call("POST", `/contacts/${ana}/card`, { stageId: lost, confirmedByOwner: true }))).toBe("reason_required")
    const r = await call("POST", `/contacts/${ana}/card`, { stageId: lost, lostReason: "sem interesse", confirmedByOwner: true })
    expect(b(r).card.status).toBe("lost")
    // a stage of the other account's funnel never moves this contact
    const other = await stage(acc2, "Ganho")
    expect((await call("POST", `/contacts/${ana}/card`, { stageId: other, confirmedByOwner: true })).status).toBe(404)
    const won = await stage(acc1, "Ganho")
    expect(code(await call("POST", `/contacts/${ana}/card`, { stageId: won, expectedUpdatedAt: "2000-01-01T00:00:00Z", confirmedByOwner: true }))).toBe("stale")
    expect(code(await call("POST", `/contacts/${ana}/card`, { stageId: "x", confirmedByOwner: true }))).toBe("validation")
    expect(code(await call("POST", `/contacts/${ana}/card`, { stageId: won, color: 1, confirmedByOwner: true }))).toBe("validation")
  })

  it("changes tags with the owner's yes, inside the contact's account", async () => {
    expect(code(await call("POST", `/contacts/${ana}/tags`, { add: ["Lead quente"] }))).toBe("owner_confirmation_required")
    const r = await call("POST", `/contacts/${ana}/tags`, { add: ["Lead quente", "guia"], confirmedByOwner: true })
    expect(b(r).tags).toEqual(["guia", "lead quente"])
    const r2 = await call("POST", `/contacts/${ana}/tags`, { remove: ["guia"], confirmedByOwner: true })
    expect(b(r2).tags).toEqual(["lead quente"])
    // the tag was created in Ana's account only
    const tags = await db.query<{ ig_account_id: string }>(`select ig_account_id from tags`)
    expect(tags.every((t) => t.ig_account_id === acc1)).toBe(true)
    expect(b(await call("POST", `/contacts/${bia}/tags`, { add: ["vip"], confirmedByOwner: true })).tags).toEqual(["vip"])
    expect(code(await call("POST", `/contacts/${ana}/tags`, { confirmedByOwner: true }))).toBe("validation")
    expect(code(await call("POST", `/contacts/${ana}/tags`, { add: ["!!"], confirmedByOwner: true }))).toBe("validation")
    expect(code(await call("POST", `/contacts/${ana}/tags`, { add: Array.from({ length: 11 }, (_, i) => `t${i}`), confirmedByOwner: true }))).toBe("limit")
  })

  it("read keys and other owners' contacts are refused", async () => {
    const k = await createKey(db, userId, { name: "Muse", scope: "read" })
    if (!k.ok) throw new Error("no key")
    expect(code(await call("POST", `/contacts/${ana}/tags`, { add: ["x"], confirmedByOwner: true }, `Bearer ${k.value}`))).toBe("read_only_key")
    const [o] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    const [oacc] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-9', 'o', $2, now() + interval '60 days') returning id`,
      [o.id, encrypt("t", KEY)],
    )
    const [oc] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid) values ($1, 'z') returning id`, [oacc.id])
    expect((await call("POST", `/contacts/${oc.id}/tags`, { add: ["x"], confirmedByOwner: true })).status).toBe(403)
    expect((await call("POST", `/contacts/${oc.id}/card`, { stageId: await stage(oacc.id, "Ganho"), confirmedByOwner: true })).status).toBe(403)
  })
})
