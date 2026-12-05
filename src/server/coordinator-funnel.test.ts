import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"
import { ensurePipeline } from "./crm"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-funnel"

describe("coordinator API: funnel stages and card value", () => {
  let db: Db
  let owner: string
  let acc1: string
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
    acc1 = await account(owner, "ig-1")
    ana = await contact(acc1)
    other = await contact(await account(u2, "ig-2"))
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code

  it("adds a stage freely, renames and flags it only with the owner's yes, moves it, deletes an empty one", async () => {
    const p = await ensurePipeline(db, acc1)
    expect((await call("POST", "/crm/stages", { pipelineId: p.id, name: "Avaliação" })).status).toBe(201)
    const stages = (await ensurePipeline(db, acc1)).stages
    const s = stages.find((x) => x.name === "Avaliação")!
    expect(code(await call("PATCH", "/crm/stages", { stageId: s.id, name: "Avaliação grátis" }))).toBe("owner_confirmation_required")
    const r = await call("PATCH", "/crm/stages", { stageId: s.id, name: "Avaliação grátis", humanOnly: true, confirmedByOwner: true })
    expect(b(r).stage).toMatchObject({ name: "Avaliação grátis", humanOnly: true })
    const moved = await call("PATCH", "/crm/stages", { stageId: s.id, move: -1 })
    expect(b(moved).stage.position).toBeLessThan(s.position)
    expect(code(await call("PATCH", "/crm/stages", { stageId: s.id }))).toBe("validation")
    expect(code(await call("DELETE", "/crm/stages", { stageId: s.id }))).toBe("owner_confirmation_required")
    expect((await call("DELETE", "/crm/stages", { stageId: s.id, confirmedByOwner: true })).status).toBe(200)
    expect(code(await call("DELETE", "/crm/stages", { stageId: s.id, confirmedByOwner: true }))).toBe("not_found")
  })

  it("does not delete a stage that still has cards, nor touch another owner's funnel", async () => {
    const p = await ensurePipeline(db, acc1)
    await call("POST", "/contacts/" + ana + "/value", { value: 10, confirmedByOwner: true })
    const first = p.stages.find((x) => x.kind === "open")!
    const used = (await db.query<{ stage_id: string }>(`select stage_id from crm_deals limit 1`))[0].stage_id
    expect(first.id).toBeTruthy()
    expect(code(await call("DELETE", "/crm/stages", { stageId: used, confirmedByOwner: true }))).toBe("not_empty")
    const q = await ensurePipeline(db, (await db.query<{ ig_account_id: string }>(`select ig_account_id from contacts where id = $1`, [other]))[0].ig_account_id)
    expect(code(await call("POST", "/crm/stages", { pipelineId: q.id, name: "X" }))).toBe("not_found")
  })

  it("sets and clears a card value, keeping the title unless one is sent", async () => {
    expect(code(await call("POST", `/contacts/${ana}/value`, { value: 1500 }))).toBe("owner_confirmation_required")
    const r = await call("POST", `/contacts/${ana}/value`, { value: 1500.5, title: "Facetas", confirmedByOwner: true })
    expect(b(r).card).toEqual({ valueCents: 150050, title: "Facetas" })
    expect(b(await call("POST", `/contacts/${ana}/value`, { value: 2000, confirmedByOwner: true })).card).toEqual({ valueCents: 200000, title: "Facetas" })
    expect(b(await call("POST", `/contacts/${ana}/value`, { value: null, confirmedByOwner: true })).card.valueCents).toBeNull()
    expect(code(await call("POST", `/contacts/${ana}/value`, { value: -1, confirmedByOwner: true }))).toBe("validation")
    expect(code(await call("POST", `/contacts/${other}/value`, { value: 1, confirmedByOwner: true }))).toBe("forbidden")
  })

  it("a read-only key cannot write", async () => {
    const k = await createKey(db, owner, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    expect(code(await call("POST", `/contacts/${ana}/value`, { value: 1, confirmedByOwner: true }, `Bearer ${k.value}`))).toBe("read_only_key")
  })
})
