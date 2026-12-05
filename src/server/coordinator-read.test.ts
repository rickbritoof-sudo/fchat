import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { firstAgentId } from "./ai/agents"
import { addKeywordTrigger } from "./ai/triggers"
import { recordOrigin } from "./contact-origin"
import { ensurePipeline } from "./crm"
import { createKey } from "./coordinator-keys"
import type { InstagramClient } from "./instagram"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"

describe("coordinator API, phase A (read, per account)", () => {
  let db: Db
  let userId: string
  let agentId: string
  let accA: string
  let deps: CoordinatorDeps
  let mediaCalls: string[]

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    mediaCalls = []
    const ig = {
      async listMedia(token: string, igUserId: string) {
        mediaCalls.push(`${token}:${igUserId}`)
        return {
          data: [
            { id: "p1", caption: "Post 1", media_type: "IMAGE", media_product_type: "FEED", permalink: "https://instagram.com/p/1", timestamp: "2026-12-01T10:00:00Z" },
            { id: "s1", media_product_type: "STORY", timestamp: "2026-12-01T10:00:00Z" },
          ],
        }
      },
    } as unknown as InstagramClient
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), igFor: () => ig }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    agentId = await firstAgentId(db, userId)
    ;[{ id: accA }] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, ai_agent_id)
       values ($1, 'ig-a', 'rick.10x', $2, now() + interval '60 days', $3) returning id`,
      [userId, encrypt("token-a", KEY), agentId],
    )
  })

  const call = (path: string, query = "", auth: string | null = `Bearer ${SECRET}`, method = "GET") =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(query), body: undefined, authorization: auth })
  const body = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const secondAccount = async () =>
    (
      await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform)
         values ($1, 'pg-b', 'clinica.sares', $2, now() + interval '60 days', 'facebook') returning id`,
        [userId, encrypt("token-b", KEY)],
      )
    )[0].id

  it("accounts: lists each account with its agent and never a token", async () => {
    const accB = await secondAccount()
    await db.query(`update ig_accounts set ai_agent_id = null where id = $1`, [accB])
    const r = body(await call("/accounts"))
    expect(r.accounts.map((a: { username: string }) => a.username)).toEqual(["rick.10x", "clinica.sares"])
    expect(r.accounts[0]).toMatchObject({ id: accA, platform: "instagram", agent: { id: agentId }, contacts: 0, openDeals: 0 })
    expect(r.accounts[1]).toMatchObject({ id: accB, platform: "facebook", agent: null })
    expect(JSON.stringify(r)).not.toMatch(/token-a|token-b|access_token/)
    await ensurePipeline(db, accA)
    const d = body(await call(`/accounts/${accA}`))
    expect(d.funnel.map((s: { name: string }) => s.name)).toEqual(["Novo", "Em conversa", "Qualificado", "Ganho", "Perdido"])
  })

  it("someone else's account is 403, an unknown one 404", async () => {
    const [o] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('x@x.com', 'x') returning id`)
    const [acc] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-o', 'outro', $2, now()) returning id`,
      [o.id, encrypt("t", KEY)],
    )
    expect((await call(`/accounts/${acc.id}`)).status).toBe(403)
    expect((await call(`/contacts`, `accountId=${acc.id}`)).status).toBe(403)
    expect((await call(`/accounts/00000000-0000-0000-0000-000000000000`)).status).toBe(404)
  })

  it("with two accounts, lists require accountId and never mix accounts", async () => {
    const accB = await secondAccount()
    const [ca] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, 'a1', 'ana') returning id`, [accA])
    await db.query(`insert into contacts (ig_account_id, igsid, username) values ($1, 'b1', 'bia')`, [accB])
    await recordOrigin(db, ca.id, { channel: "instagram_comment", postId: "p1", keyword: "AGENTE" })
    const r = await call("/contacts")
    expect(r.status).toBe(422)
    expect(body(r).error.code).toBe("account_required")
    const a = body(await call("/contacts", `accountId=${accA}`))
    expect(a.contacts.map((c: { username: string }) => c.username)).toEqual(["ana"])
    expect(a.contacts[0]).toMatchObject({
      origin: { channel: "instagram_comment", postId: "p1", keyword: "AGENTE" },
      deal: { stage: "Novo", status: "open" },
    })
    const b = body(await call("/contacts", `accountId=${accB}`))
    expect(b.contacts.map((c: { username: string }) => c.username)).toEqual(["bia"])
    expect((await call("/automations")).status).toBe(422)
    expect((await call("/posts")).status).toBe(422)
  })

  it("contacts: filters by origin and stage; one contact with fields", async () => {
    const [c1] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, 'a1', 'ana') returning id`, [accA])
    const [c2] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, 'a2', 'bob') returning id`, [accA])
    await recordOrigin(db, c1.id, { channel: "instagram_comment" })
    await recordOrigin(db, c2.id, { channel: "instagram_dm" })
    // one account: accountId may be left out
    const r = body(await call("/contacts", "source=instagram_dm"))
    expect(r.contacts.map((c: { id: string }) => c.id)).toEqual([c2.id])
    const p = await ensurePipeline(db, accA)
    expect(body(await call("/contacts", `stageId=${p.stages[1].id}`)).contacts).toEqual([])
    expect((await call("/contacts", "source=sms")).status).toBe(422)
    const one = body(await call(`/contacts/${c1.id}`))
    expect(one.contact).toMatchObject({ id: c1.id, accountId: accA, origin: { channel: "instagram_comment" }, fields: {} })
  })

  it("agent triggers come with their limits", async () => {
    await addKeywordTrigger(db, userId, { keywords: ["curso"], instruction: "Explique o curso" }, agentId)
    const r = body(await call(`/agents/${agentId}/triggers`))
    expect(r.triggers).toHaveLength(1)
    expect(r.triggers[0]).toMatchObject({ kind: "keyword", keywords: ["curso"], instruction: "Explique o curso" })
    expect(r.limits).toMatchObject({ maxTriggers: 30, maxKeywordsPerTrigger: 20, maxInstruction: 1000, maxLinkTitle: 20 })
    expect((await call(`/agents/00000000-0000-0000-0000-000000000000/triggers`)).status).toBe(404)
  })

  it("automations: list and detail of the account", async () => {
    const [a] = await db.query<{ id: string }>(`insert into automations (ig_account_id, name, status) values ($1, 'TESTE AGENTE', 'draft') returning id`, [accA])
    await db.query(
      `insert into triggers (automation_id, ig_account_id, type, post_scope, media_ids, keywords_include, match, is_active, public_replies)
       values ($1, $2, 'comment', 'specific', '{p1}', '{agente}', 'contains', false, '{"Te mandei no direct"}')`,
      [a.id, accA],
    )
    const list = body(await call("/automations"))
    expect(list.automations).toHaveLength(1)
    expect(list.automations[0]).toMatchObject({ id: a.id, status: "draft", trigger: { postScope: "specific", postIds: ["p1"], keywords: ["agente"], publicReplies: 1 }, runs: { total: 0 } })
    expect(body(await call("/automations", "status=live")).automations).toEqual([])
    const one = body(await call(`/automations/${a.id}`))
    expect(one.automation.name).toBe("TESTE AGENTE")
    expect(one.content).toMatchObject({ keywords: ["agente"] })
  })

  it("posts come from Meta for that account, without stories", async () => {
    const r = body(await call("/posts"))
    expect(r.posts).toMatchObject([{ id: "p1", url: "https://instagram.com/p/1", caption: "Post 1", kind: "post", timestamp: "2026-12-01T10:00:00Z" }])
    expect(mediaCalls).toEqual(["token-a:ig-a"])
  })

  it("a read key reads all of phase A", async () => {
    const k = await createKey(db, userId, { name: "muse", scope: "read" })
    if (!k.ok) throw new Error("no key")
    expect((await call("/accounts", "", `Bearer ${k.value}`)).status).toBe(200)
    expect((await call("/contacts", "", `Bearer ${k.value}`)).status).toBe(200)
  })
})
