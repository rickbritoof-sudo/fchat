import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { adsState } from "./meta-ads"
import { linkAdAccountLogged, listActions } from "./meta-ads-policy"

const SECRET = "coord-secret-ads-link"

describe("Meta Ads: linking an ad account to a connected account", () => {
  let db: Db
  let userId: string
  let acc: string
  let foreign: string

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@x.com', 'x') returning id`)
    const [{ id: other }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    const ig = (u: string, n: string) =>
      db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, '\\x00', now()) returning id`, [u, n])
    ;[{ id: acc }] = await ig(userId, "saresclass")
    ;[{ id: foreign }] = await ig(other, "outra")
    await db.query(`insert into meta_ad_accounts (id, user_id, name) values ('act_111', $1, 'Sares')`, [userId])
  })

  it("the owner's link is saved, shown and logged; another owner's account is refused", async () => {
    expect(await linkAdAccountLogged(db, userId, "act_111", acc, { requestedBy: "owner" })).toEqual({ ok: true, before: null, after: acc })
    expect((await adsState(db, userId)).accounts[0].igAccountId).toBe(acc)
    expect(await linkAdAccountLogged(db, userId, "act_111", foreign, { requestedBy: "owner" })).toEqual({ ok: false, error: "account_not_found" })
    expect((await adsState(db, userId)).accounts[0].igAccountId).toBe(acc)
    const [log] = await listActions(db, userId, "act_111")
    expect(log).toMatchObject({ kind: "link", requestedBy: "owner", before: { accountId: null }, after: { accountId: acc } })
  })

  it("the Coordinator links and unlinks through the API, with its key name in the log", async () => {
    const deps: CoordinatorDeps = { db, secret: SECRET, ai: {} as AiClient, encKey: "k", version: "t", limiter: new RateLimiter() }
    const post = (adAccountId: string, body: unknown) =>
      handleCoordinator(deps, { method: "POST", path: ["ads", "accounts", adAccountId, "link"], query: new URLSearchParams(), body, authorization: `Bearer ${SECRET}` })
    const r = await post("act_111", { accountId: acc, reason: "conta da Sares" })
    expect(r).toMatchObject({ status: 200, body: { ok: true, accountId: acc, previousAccountId: null } })
    expect((await post("act_111", { accountId: foreign })).status).toBe(404)
    expect((await post("act_999", { accountId: acc })).status).toBe(404)
    expect((await post("act_111", { accountId: "x" })).status).toBe(422)
    expect((await post("act_111", { accountId: null })).body).toMatchObject({ ok: true, accountId: null, previousAccountId: acc })
    const log = await listActions(db, userId, "act_111")
    expect(log.map((x) => [x.kind, x.requestedBy, x.reason])).toEqual([
      ["unlink", "coordinator", null],
      ["link", "coordinator", "conta da Sares"],
    ])
    expect(log[0].keyName).toBeTruthy()
  })
})
