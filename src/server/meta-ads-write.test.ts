import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { AdsError, type AdsClient } from "./meta-ads"
import { listActions, setPolicy } from "./meta-ads-policy"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-ads-write"

function fakeAds() {
  const posts: { path: string; params: Record<string, string> }[] = []
  let n = 900
  const f = {
    posts,
    fail: null as AdsError | null,
    async create(token: string, path: string, params: Record<string, string>) {
      if (token !== "user-token") throw new Error("wrong token")
      if (f.fail) throw f.fail
      posts.push({ path, params })
      return { id: String(++n) }
    },
  }
  return f as typeof f & AdsClient
}

describe("Meta Ads: the Coordinator creates, always paused", () => {
  let db: Db
  let userId: string
  let ads: ReturnType<typeof fakeAds>
  let deps: CoordinatorDeps
  const post = (path: string, body: Record<string, unknown>) =>
    handleCoordinator(deps, { method: "POST", path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: `Bearer ${SECRET}` })
  const err = (r: { body: unknown }) => (r.body as { error?: { code: string } }).error?.code

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ads = fakeAds()
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), ads }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@x.com', 'x') returning id`)
    await db.query(`insert into meta_ads_connections (user_id, access_token_enc, scopes) values ($1, $2, '{ads_read,ads_management}')`, [userId, encrypt("user-token", KEY)])
    await db.query(`insert into meta_ad_accounts (id, user_id, name, currency) values ('act_111', $1, 'Sares', 'BRL')`, [userId])
  })

  it("creates a campaign paused, budget in cents, and logs it", async () => {
    const r = await post("/ads/campaigns", { adAccountId: "act_111", name: "Leads facetas", objective: "OUTCOME_LEADS", dailyBudget: 25.5, reason: "teste" })
    expect(r.status).toBe(201)
    expect(r.body).toMatchObject({ ok: true, id: "901", status: "PAUSED" })
    expect(ads.posts[0]).toEqual({
      path: "act_111/campaigns",
      params: { name: "Leads facetas", objective: "OUTCOME_LEADS", status: "PAUSED", special_ad_categories: "[]", daily_budget: "2550" },
    })
    const [log] = await listActions(db, userId, "act_111")
    expect(log).toMatchObject({ kind: "create_campaign", status: "done", targetId: "901", requestedBy: "coordinator", reason: "teste", after: { status: "PAUSED", dailyBudget: 25.5 } })
    expect(JSON.stringify(log)).not.toContain("user-token")
  })

  it("without a campaign budget, says the ad sets hold it", async () => {
    await post("/ads/campaigns", { adAccountId: "act_111", name: "X", objective: "OUTCOME_ENGAGEMENT" })
    expect(ads.posts[0].params).toMatchObject({ is_adset_budget_sharing_enabled: "false" })
    expect(ads.posts[0].params.daily_budget).toBeUndefined()
  })

  it("creates an ad set and an ad (creative first), both paused", async () => {
    const s = await post("/ads/adsets", {
      adAccountId: "act_111",
      campaignId: "901",
      name: "Guarulhos 25-45",
      optimizationGoal: "LEAD_GENERATION",
      destinationType: "ON_AD",
      dailyBudget: 20,
      targeting: { geo_locations: { cities: [{ key: "123", radius: 15, distance_unit: "kilometer" }] }, age_min: 25, age_max: 45 },
    })
    expect(s.status).toBe(201)
    expect(ads.posts[0].params).toMatchObject({ campaign_id: "901", status: "PAUSED", daily_budget: "2000", billing_event: "IMPRESSIONS", destination_type: "ON_AD" })
    const a = await post("/ads/ads", {
      adAccountId: "act_111",
      adsetId: "901",
      name: "Vídeo facetas",
      creative: { pageId: "555", instagramUserId: "777", message: "Agende sua avaliação", link: "https://sares.com.br", imageUrl: "https://x.com/a.jpg", callToAction: "LEARN_MORE" },
    })
    expect(a.status).toBe(201)
    expect(ads.posts.map((p) => p.path)).toEqual(["act_111/adsets", "act_111/adcreatives", "act_111/ads"])
    expect(JSON.parse(ads.posts[1].params.object_story_spec)).toMatchObject({ page_id: "555", instagram_user_id: "777", link_data: { picture: "https://x.com/a.jpg" } })
    expect(ads.posts[2].params).toMatchObject({ adset_id: "901", status: "PAUSED", creative: JSON.stringify({ creative_id: "902" }) })
  })

  it("follows the owner's rules before calling Meta: suggest blocks, the daily cap holds", async () => {
    await setPolicy(db, userId, "act_111", { autonomy: "approve", dailyCap: 30, monthlyCap: 900 })
    const over = await post("/ads/campaigns", { adAccountId: "act_111", name: "X", objective: "OUTCOME_LEADS", dailyBudget: 31 })
    expect([over.status, err(over)]).toEqual([422, "cap_exceeded"])
    await setPolicy(db, userId, "act_111", { autonomy: "suggest", dailyCap: 30, monthlyCap: 900 })
    const s = await post("/ads/campaigns", { adAccountId: "act_111", name: "X", objective: "OUTCOME_LEADS" })
    expect([s.status, err(s)]).toEqual([403, "autonomy_suggest"])
    expect(ads.posts).toHaveLength(0)
    expect((await listActions(db, userId, "act_111")).filter((x) => x.status === "blocked")).toHaveLength(2)
  })

  it("refuses without ads_management, another owner's ad account, or bad input; logs Meta's failure", async () => {
    expect(err(await post("/ads/campaigns", { adAccountId: "act_999", name: "X", objective: "OUTCOME_LEADS" }))).toBe("not_found")
    expect(err(await post("/ads/campaigns", { adAccountId: "act_111", name: "X", objective: "BUY_STUFF" }))).toBe("validation")
    expect(err(await post("/ads/adsets", { adAccountId: "act_111", campaignId: "901", name: "X", optimizationGoal: "LEAD_GENERATION" }))).toBe("validation")
    expect(err(await post("/ads/ads", { adAccountId: "act_111", adsetId: "901", name: "X", creative: { pageId: "1", message: "m", link: "http://x" } }))).toBe("validation")
    ads.fail = new AdsError("Invalid parameter", 100)
    const f = await post("/ads/campaigns", { adAccountId: "act_111", name: "X", objective: "OUTCOME_LEADS" })
    expect([f.status, err(f)]).toEqual([502, "meta_error"])
    expect((await listActions(db, userId, "act_111"))[0]).toMatchObject({ status: "failed", error: "Invalid parameter" })
    await db.query(`update meta_ads_connections set scopes = '{ads_read}'`)
    expect(err(await post("/ads/campaigns", { adAccountId: "act_111", name: "X", objective: "OUTCOME_LEADS" }))).toBe("meta_write_permission")
  })
})
