import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"
import { ensureDeal, ensurePipeline, moveDeal } from "./crm"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-e"

describe("coordinator API, phase E (CRM read per account)", () => {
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
    const account = async (ig: string, name: string) =>
      (
        await db.query<{ id: string }>(
          `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $3, $4, now() + interval '60 days') returning id`,
          [userId, ig, name, encrypt("t", KEY)],
        )
      )[0].id
    acc1 = await account("ig-1", "rick.10x")
    acc2 = await account("ig-2", "saresclass")
    const contact = async (acc: string, igsid: string, name: string, kw: string) =>
      (
        await db.query<{ id: string }>(
          `insert into contacts (ig_account_id, igsid, username, source_channel, source_keyword, source_post_id) values ($1, $2, $3, 'instagram_comment', $4, 'p1') returning id`,
          [acc, igsid, name, kw],
        )
      )[0].id
    ana = await contact(acc1, "u1", "ana", "guia")
    bia = await contact(acc2, "u1", "bia", "botox")
    await db.query(`insert into messages (contact_id, direction, kind, body) values ($1, 'in', 'text', '{"text":"quero o guia"}')`, [ana])
    await db.query(`insert into messages (contact_id, direction, kind, body, sent_by) values ($1, 'out', 'text', '{"text":"aqui está"}', 'bot')`, [ana])
    await db.query(
      `insert into comment_events (ig_account_id, comment_id, media_id, igsid, text, commented_at, contact_id, status) values ($1, 'c1', 'p1', 'u1', 'guia', now(), $2, 'replied')`,
      [acc1, ana],
    )
    await db.query(
      `insert into comment_events (ig_account_id, comment_id, media_id, igsid, text, commented_at, status, ai_reply_status) values ($1, 'c2', 'p1', 'u7', 'amei', now(), 'ignored', 'sent')`,
      [acc1],
    )
    const p = await ensurePipeline(db, acc1)
    const deal = await ensureDeal(db, ana)
    const qualified = p.stages.find((s) => s.name === "Qualificado")!
    expect((await moveDeal(db, { dealId: deal!, accountIds: [acc1], stageId: qualified.id, actor: { by: "ai" } })).ok).toBe(true)
    await ensureDeal(db, bia)
  })

  const call = (path: string, auth = `Bearer ${SECRET}`) => {
    const [p, qs] = path.split("?")
    return handleCoordinator(deps, { method: "GET", path: p.split("/").filter(Boolean), query: new URLSearchParams(qs ?? ""), body: null, authorization: auth })
  }
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code

  it("with two accounts, every CRM read needs accountId", async () => {
    expect(code(await call("/crm/pipeline"))).toBe("account_required")
    expect(code(await call("/activity"))).toBe("account_required")
  })

  it("pipeline: stages of that account with card counts, never the other account's", async () => {
    const r = await call(`/crm/pipeline?accountId=${acc1}`)
    expect(r.status).toBe(200)
    const stages = b(r).pipeline.stages as { name: string; cards: number }[]
    expect(stages.map((s) => [s.name, s.cards])).toEqual([["Novo", 0], ["Em conversa", 0], ["Qualificado", 1], ["Ganho", 0], ["Perdido", 0]])
    expect(b(r).totals).toEqual({ open: 1, won: 0, lost: 0 })
    const r2 = await call(`/crm/pipeline?accountId=${acc2}`)
    expect((b(r2).pipeline.stages as { cards: number }[]).reduce((n, s) => n + s.cards, 0)).toBe(1)
    expect(b(r2).pipeline.id).not.toBe(b(r).pipeline.id)
  })

  it("timeline: messages, comments and card moves of one person, oldest first", async () => {
    const r = await call(`/contacts/${ana}/timeline`)
    expect(r.status).toBe(200)
    expect(b(r).accountId).toBe(acc1)
    const types = (b(r).timeline as { type: string }[]).map((t) => t.type)
    expect(types).toEqual(expect.arrayContaining(["message", "comment", "card"]))
    const msgs = (b(r).timeline as { type: string; text: string; by: string }[]).filter((t) => t.type === "message")
    expect(msgs.map((m) => [m.text, m.by])).toEqual([["quero o guia", "contact"], ["aqui está", "automation"]])
    const moved = (b(r).timeline as { type: string; kind: string; toStage: string; by: string }[]).find((t) => t.type === "card" && t.kind === "moved")
    expect(moved).toMatchObject({ toStage: "Qualificado", by: "ai" })
    // the other account's person with the same Instagram id is another contact
    const r2 = await call(`/contacts/${bia}/timeline`)
    expect((b(r2).timeline as { type: string }[]).filter((t) => t.type === "message")).toEqual([])
  })

  it("activity: new contacts with origin, card moves and comments of that account only", async () => {
    const r = await call(`/activity?accountId=${acc1}`)
    expect(r.status).toBe(200)
    const events = b(r).events as { type: string; username: string }[]
    expect(events.map((e) => e.type).sort()).toEqual(["card.moved", "contact.created"])
    expect(events.every((e) => e.username === "ana")).toBe(true)
    expect(b(r).comments).toMatchObject({ total: 2, byAutomation: 1, byAi: 1, unanswered: 0 })
    const r2 = await call(`/activity?accountId=${acc2}`)
    expect((b(r2).events as { username: string }[]).map((e) => e.username)).toEqual(["bia"])
    expect(code(await call(`/activity?accountId=${acc1}&since=ontem`))).toBe("validation")
    expect((b(await call(`/activity?accountId=${acc1}&since=2999-01-01T00:00:00Z`)).events as unknown[]).length).toBe(0)
  })

  it("other owners' contacts are forbidden; a read key can read", async () => {
    const [o] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    const [oacc] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-9', 'outro', $2, now() + interval '60 days') returning id`,
      [o.id, encrypt("t", KEY)],
    )
    const [oc] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid) values ($1, 'z') returning id`, [oacc.id])
    expect((await call(`/contacts/${oc.id}/timeline`)).status).toBe(403)
    expect((await call(`/crm/pipeline?accountId=${oacc.id}`)).status).toBe(403)
    const k = await createKey(db, userId, { name: "Muse", scope: "read" })
    if (!k.ok) throw new Error("no key")
    expect((await call(`/crm/pipeline?accountId=${acc1}`, `Bearer ${k.value}`)).status).toBe(200)
  })
})
