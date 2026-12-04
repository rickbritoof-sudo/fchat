import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-c3"

describe("coordinator API, phase C3 (automations)", () => {
  let db: Db
  let userId: string
  let accId: string
  let acc2: string
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    const ins = (ig: string, name: string) =>
      db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
         values ($1, $2, $3, $4, now() + interval '60 days') returning id`,
        [userId, ig, name, encrypt("t", KEY)],
      )
    ;[{ id: accId }] = await ins("ig-1", "rick.10x")
    ;[{ id: acc2 }] = await ins("ig-2", "saresclass")
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code
  const full = () => ({
    accountId: accId,
    name: "Guia",
    scope: "specific",
    posts: ["p1"],
    keywords: ["guia"],
    linkDm: { text: "Aqui está", links: [{ title: "Abrir", url: "https://example.com/guia" }] },
  })
  const create = async (body: Record<string, unknown> = full()) => {
    const r = await call("POST", "/automations", body)
    expect(r.status).toBe(201)
    return b(r).automation.id as string
  }

  it("creates a draft only, never live, and says what is missing to activate", async () => {
    const r = await call("POST", "/automations", { accountId: accId, name: "Rascunho" })
    expect(r.status).toBe(201)
    expect(b(r).automation.status).toBe("draft")
    expect(b(r).missingToActivate.map((i: { field: string }) => i.field)).toEqual(expect.arrayContaining(["posts", "keywords"]))
    const [t] = await db.query<{ n: number }>(`select count(*)::int n from triggers`)
    expect(t.n).toBe(0)
    const id = await create()
    const full2 = await call("GET", `/automations/${id}`)
    expect(b(full2).content).toMatchObject({ scope: "specific", keywords: ["guia"], posts: [{ id: "p1" }] })
  })

  it("askData: asks for the data before the material, checked like the rest", async () => {
    const id = await create({ ...full(), askData: { on: true, text: "Me passa seu nome e WhatsApp?", fields: ["phone", "name"] } })
    const r = await call("GET", `/automations/${id}`)
    expect(b(r).content.askData).toEqual({ on: true, text: "Me passa seu nome e WhatsApp?", fields: ["name", "phone"] })
    expect(code(await call("POST", "/automations", { ...full(), askData: { on: true, fields: ["cpf"] } }))).toBe("validation")
    expect(code(await call("POST", "/automations", { ...full(), askData: { on: true, text: "Garantimos resultado sem dor!", fields: ["name"] } }))).toBe("forbidden_content")
    const empty = await call("POST", "/automations", { ...full(), askData: { on: true, text: "", fields: [] } })
    expect(b(empty).missingToActivate.map((i: { field: string }) => i.field)).toContain("askData")
  })

  it("create validates the account and the shape", async () => {
    expect(code(await call("POST", "/automations", { name: "X" }))).toBe("account_required")
    expect(code(await call("POST", "/automations", { accountId: accId }))).toBe("validation")
    expect(code(await call("POST", "/automations", { ...full(), nope: 1 }))).toBe("validation")
    expect(code(await call("POST", "/automations", { ...full(), scope: "all" }))).toBe("validation")
    expect(code(await call("POST", "/automations", { ...full(), firstDm: { extra: [{ title: "a", kind: "call" }] } }))).toBe("validation")
    expect(code(await call("POST", "/automations", { ...full(), firstDm: { text: "Garantimos resultado sem dor!" } }))).toBe("forbidden_content")
    const [other] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    const [oacc] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-9', 'outro', $2, now() + interval '60 days') returning id`,
      [other.id, encrypt("t", KEY)],
    )
    expect(code(await call("POST", "/automations", { ...full(), accountId: oacc.id }))).toBe("forbidden")
  })

  it("activating needs the owner's yes and complete content; pause needs nothing", async () => {
    const draft = await create({ accountId: accId, name: "Incompleta" })
    expect(code(await call("POST", `/automations/${draft}/activate`, {}))).toBe("owner_confirmation_required")
    expect(code(await call("POST", `/automations/${draft}/activate`, { confirmedByOwner: true }))).toBe("incomplete")
    expect(code(await call("POST", `/automations/${draft}/pause`))).toBe("not_published")

    const id = await create()
    const on = await call("POST", `/automations/${id}/activate`, { confirmedByOwner: true })
    expect(on.status).toBe(200)
    expect(b(on).automation.status).toBe("live")
    const off = await call("POST", `/automations/${id}/pause`)
    expect(b(off).automation.status).toBe("stopped")
    const [t] = await db.query<{ is_active: boolean }>(`select is_active from triggers where automation_id = $1`, [id])
    expect(t.is_active).toBe(false)
    const actions = (await db.query<{ action: string; confirmed_by_owner: boolean }>(`select action, confirmed_by_owner from coordinator_audit where target_id = $1 order by created_at`, [id])).map((x) => [x.action, x.confirmed_by_owner])
    expect(actions).toEqual([["automation.create", false], ["automation.activate", true], ["automation.pause", false]])
  })

  it("a conflict with another live automation is a 422 until the owner accepts it", async () => {
    const first = await create()
    await call("POST", `/automations/${first}/activate`, { confirmedByOwner: true })
    const second = await create({ ...full(), name: "Outra", posts: ["p1", "p2"] })
    const r = await call("POST", `/automations/${second}/activate`, { confirmedByOwner: true })
    expect(code(r)).toBe("conflict")
    expect(b(r).conflicts[0]).toContain("Guia")
    expect((await call("POST", `/automations/${second}/activate`, { confirmedByOwner: true, acceptConflicts: true })).status).toBe(200)
    // the same keyword on another account is not a conflict
    const there = await create({ ...full(), accountId: acc2, name: "Sares" })
    expect((await call("POST", `/automations/${there}/activate`, { confirmedByOwner: true })).status).toBe(200)
  })

  it("editing a live one keeps the published version until it is activated again", async () => {
    const id = await create()
    await call("POST", `/automations/${id}/activate`, { confirmedByOwner: true })
    const r = await call("PATCH", `/automations/${id}`, { keywords: ["ebook"], firstDm: { text: "Oi! Quer o ebook?" } })
    expect(r.status).toBe(200)
    expect(b(r).pendingChanges).toBe(true)
    const [t] = await db.query<{ keywords_include: string[] }>(`select keywords_include from triggers where automation_id = $1`, [id])
    expect(t.keywords_include).toEqual(["guia"])
    await call("POST", `/automations/${id}/activate`, { confirmedByOwner: true })
    const [t2] = await db.query<{ keywords_include: string[] }>(`select keywords_include from triggers where automation_id = $1`, [id])
    expect(t2.keywords_include).toEqual(["ebook"])
    expect(code(await call("PATCH", `/automations/${id}`, { accountId: acc2, name: "x" }))).toBe("validation")
    expect(code(await call("PATCH", `/automations/${id}`, {}))).toBe("validation")
  })

  it("test is a dry run: fires or not, why, who would answer, the messages; sends nothing", async () => {
    const id = await create({
      ...full(),
      excludedKeywords: ["spam"],
      firstDm: { text: "Oi!", button: "Quero", extra: [{ title: "Equipe", kind: "team", reply: "Já chamo alguém" }] },
    })
    const yes = await call("POST", `/automations/${id}/test`, { commentText: "me passa o guia", postId: "p1" })
    expect(b(yes)).toMatchObject({ sent: false, fires: true, reasons: [], wouldAnswer: { automationId: id, isThis: true } })
    expect(b(yes).messages[0].buttons.map((x: { title: string }) => x.title)).toEqual(["Quero", "Equipe"])
    expect(b(await call("POST", `/automations/${id}/test`, { commentText: "oi", postId: "p1" })).reasons).toEqual(["no_keyword"])
    expect(b(await call("POST", `/automations/${id}/test`, { commentText: "guia spam", postId: "p1" })).reasons).toEqual(["excluded_keyword"])
    expect(b(await call("POST", `/automations/${id}/test`, { commentText: "guia", postId: "p9" })).reasons).toEqual(["other_post"])
    expect(code(await call("POST", `/automations/${id}/test`, {}))).toBe("validation")

    // a live automation tied to the post wins over a global draft being tested
    const global = await create({ ...full(), name: "Global", scope: "any", posts: [] })
    await call("POST", `/automations/${id}/activate`, { confirmedByOwner: true })
    const g = await call("POST", `/automations/${global}/test`, { commentText: "guia", postId: "p1" })
    expect(b(g)).toMatchObject({ fires: true, wouldAnswer: { automationId: id, isThis: false } })
    const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from flow_runs`)
    expect(n).toBe(0)
  })

  it("a read key may test but not change", async () => {
    const id = await create()
    const k = await createKey(db, userId, { name: "Muse", scope: "read" })
    if (!k.ok) throw new Error("no key")
    const auth = `Bearer ${k.value}`
    expect((await call("POST", `/automations/${id}/test`, { commentText: "guia", postId: "p1" }, auth)).status).toBe(200)
    expect(code(await call("POST", `/automations/${id}/activate`, { confirmedByOwner: true }, auth))).toBe("read_only_key")
    expect(code(await call("POST", "/automations", full(), auth))).toBe("read_only_key")
    expect(code(await call("PATCH", `/automations/${id}`, { name: "x" }, auth))).toBe("read_only_key")
  })
})
