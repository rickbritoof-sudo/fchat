import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { AdsError, type AdsClient, type MetaAd, type MetaAdSet, type MetaCampaign } from "./meta-ads"
import { listActions, setPolicy } from "./meta-ads-policy"
import { dailyTotal, decideAction } from "./meta-ads-manage"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-ads-manage"

// a small ad account: one campaign on (20/day on its ad set), one paused campaign (15/day)
function fakeAds() {
  const campaigns: MetaCampaign[] = [
    { id: "101", name: "Ligada", status: "ACTIVE" },
    { id: "102", name: "Pausada", status: "PAUSED" },
  ]
  const adsets: MetaAdSet[] = [
    { id: "201", name: "A", campaign_id: "101", status: "ACTIVE", daily_budget: "2000" },
    { id: "202", name: "B", campaign_id: "102", status: "ACTIVE", daily_budget: "1500" },
  ]
  const ads: MetaAd[] = [{ id: "301", name: "Anúncio", adset_id: "201", campaign_id: "101", status: "PAUSED" }]
  const updates: { id: string; params: Record<string, string> }[] = []
  const f = {
    campaigns: async () => campaigns,
    adsets: async () => adsets,
    ads: async () => ads,
    updates,
    fail: null as AdsError | null,
    async update(token: string, id: string, params: Record<string, string>) {
      if (token !== "user-token") throw new Error("wrong token")
      if (f.fail) throw f.fail
      updates.push({ id, params })
      const all = [...campaigns, ...adsets, ...ads] as { id: string; status?: string; daily_budget?: string }[]
      const x = all.find((y) => y.id === id)!
      if (params.status) x.status = params.status
      if (params.daily_budget) x.daily_budget = params.daily_budget
    },
  }
  return f as typeof f & AdsClient
}

describe("Meta Ads: turning on and budgets, under the owner's rules", () => {
  let db: Db
  let userId: string
  let ads: ReturnType<typeof fakeAds>
  let deps: CoordinatorDeps
  const post = (path: string, body: Record<string, unknown>) =>
    handleCoordinator(deps, { method: "POST", path: path.split("/").filter(Boolean), query: new URLSearchParams(), body: { adAccountId: "act_111", ...body }, authorization: `Bearer ${SECRET}` })
  const res = (r: { status: number; body: unknown }) => ({ ...(r.body as Record<string, unknown>), status: r.status }) as Record<string, unknown> & { status: number }
  const owner = () => ({ db, encKey: KEY, ads })

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ads = fakeAds()
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), ads }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@x.com', 'x') returning id`)
    await db.query(`insert into meta_ads_connections (user_id, access_token_enc, scopes) values ($1, $2, '{ads_read,ads_management}')`, [userId, encrypt("user-token", KEY)])
    await db.query(`insert into meta_ad_accounts (id, user_id, name, currency) values ('act_111', $1, 'Sares', 'BRL')`, [userId])
    await setPolicy(db, userId, "act_111", { autonomy: "approve", dailyCap: 40, monthlyCap: 1240 })
  })

  it("counts what can spend: active campaigns, their own budget or their active ad sets", async () => {
    expect(dailyTotal(await ads.campaigns("", ""), await ads.adsets("", ""))).toBe(20)
    expect(dailyTotal([{ id: "1", name: "x", status: "ACTIVE", daily_budget: "5000" }], [{ id: "2", name: "s", campaign_id: "1", status: "ACTIVE", daily_budget: "999" }])).toBe(50)
  })

  it("pausing and lowering a budget run at once", async () => {
    expect(res(await post("/ads/campaigns/101/status", { status: "PAUSED" }))).toMatchObject({ status: 200, done: true, dailyTotalAfter: 0 })
    expect(res(await post("/ads/adsets/201/budget", { dailyBudget: 10 }))).toMatchObject({ status: 200, done: true })
    expect(ads.updates).toEqual([
      { id: "101", params: { status: "PAUSED" } },
      { id: "201", params: { daily_budget: "1000" } },
    ])
  })

  it("turning on waits for the owner; her approval sends it after checking the caps again", async () => {
    const r = res(await post("/ads/campaigns/102/status", { status: "ACTIVE", reason: "dobrar alcance" }))
    expect(r).toMatchObject({ status: 202, pending: true, dailyTotalBefore: 20, dailyTotalAfter: 35 })
    expect(ads.updates).toHaveLength(0)
    expect(await decideAction(owner(), userId, r.actionId as string, true)).toEqual({ ok: true, status: "done" })
    expect(await decideAction(owner(), userId, r.actionId as string, true)).toEqual({ ok: false, status: "not_found" })
    expect(ads.updates).toEqual([{ id: "102", params: { status: "ACTIVE" } }])
    const [log] = await listActions(db, userId, "act_111")
    expect(log).toMatchObject({ kind: "activate", status: "done", before: { status: "PAUSED" }, after: { status: "ACTIVE" }, reason: "dobrar alcance" })
  })

  it("a rejected change is never sent; the cap blocks even in autonomous mode and at approval time", async () => {
    const r = res(await post("/ads/adsets/201/budget", { dailyBudget: 30 }))
    expect(r.status).toBe(202)
    expect(await decideAction(owner(), userId, r.actionId as string, false)).toEqual({ ok: true, status: "rejected" })
    expect(res(await post("/ads/adsets/201/budget", { dailyBudget: 41 }))).toMatchObject({ status: 422, error: { code: "cap_exceeded" } })
    await setPolicy(db, userId, "act_111", { autonomy: "auto", dailyCap: 40, monthlyCap: 1240 })
    expect(res(await post("/ads/adsets/201/budget", { dailyBudget: 30 }))).toMatchObject({ status: 200, done: true })
    // asked while within the cap, approved after the cap went down: blocked, not sent
    await setPolicy(db, userId, "act_111", { autonomy: "approve", dailyCap: 40, monthlyCap: 1240 })
    const p = res(await post("/ads/campaigns/102/status", { status: "ACTIVE" }))
    expect(p).toMatchObject({ status: 422 }) // 30 + 15 > 40
    await setPolicy(db, userId, "act_111", { autonomy: "approve", dailyCap: 50, monthlyCap: 1550 })
    const q = res(await post("/ads/campaigns/102/status", { status: "ACTIVE" }))
    expect(q.status).toBe(202)
    await setPolicy(db, userId, "act_111", { autonomy: "approve", dailyCap: 40, monthlyCap: 1240 })
    expect(await decideAction(owner(), userId, q.actionId as string, true)).toMatchObject({ ok: false, status: "blocked" })
    expect(ads.updates).toEqual([{ id: "201", params: { daily_budget: "3000" } }])
  })

  it("'suggest only' blocks everything; bad input and unknown ids are refused", async () => {
    await setPolicy(db, userId, "act_111", { autonomy: "suggest", dailyCap: 40, monthlyCap: 1240 })
    expect(res(await post("/ads/campaigns/101/status", { status: "PAUSED" }))).toMatchObject({ status: 403, error: { code: "autonomy_suggest" } })
    await setPolicy(db, userId, "act_111", { autonomy: "approve", dailyCap: 40, monthlyCap: 1240 })
    expect(res(await post("/ads/campaigns/101/status", { status: "DELETED" })).status).toBe(422)
    expect(res(await post("/ads/ads/301/budget", { dailyBudget: 5 })).status).toBe(422)
    expect(res(await post("/ads/campaigns/999/status", { status: "PAUSED" })).status).toBe(404)
    expect(res(await post("/ads/campaigns/101/status", { status: "PAUSED", adAccountId: "act_999" })).status).toBe(404)
    ads.fail = new AdsError("nope", 100)
    expect(res(await post("/ads/campaigns/101/status", { status: "PAUSED" }))).toMatchObject({ status: 502, error: { code: "meta_error" } })
    expect((await listActions(db, userId, "act_111"))[0]).toMatchObject({ status: "failed" })
  })
})
