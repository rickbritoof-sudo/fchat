import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { AdsError, adsApp, discoverAdAccounts, adsReport, adsState, disconnectAds, httpAds, linkAdAccount, resultOf, saveConnection, type AdsClient } from "./meta-ads"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-ads"

function fakeAds(): AdsClient & { calls: string[]; fail?: AdsError } {
  const f: AdsClient & { calls: string[]; fail?: AdsError } = {
    calls: [],
    async me() {
      return { id: "1", name: "Dona" }
    },
    async tokenInfo() {
      return { type: "USER", scopes: ["ads_read"], adAccountIds: ["act_111"] }
    },
    async adAccount(_t, id) {
      return { id, name: "X" }
    },
    async adAccounts() {
      return [{ id: "act_111", name: "Sares", currency: "BRL" }]
    },
    async campaigns(token, id) {
      f.calls.push(`campaigns ${id} ${token}`)
      if (f.fail) throw f.fail
      return [
        { id: "c1", name: "Mensagens", effective_status: "ACTIVE", objective: "OUTCOME_ENGAGEMENT", daily_budget: "3000" },
        { id: "c2", name: "Parada", effective_status: "PAUSED" },
      ]
    },
    async create() {
      throw new Error("no writes in read tests")
    },
    async update() {
      throw new Error("no writes in read tests")
    },
    async adsets() {
      return [
        { id: "s1", name: "Público A", campaign_id: "c1", effective_status: "ACTIVE", daily_budget: "2000", optimization_goal: "CONVERSATIONS" },
        { id: "s2", name: "Público B", campaign_id: "c2", effective_status: "PAUSED" },
      ]
    },
    async ads() {
      return [
        { id: "a1", name: "Vídeo", campaign_id: "c1", adset_id: "s1", effective_status: "ACTIVE" },
        { id: "a2", name: "Foto", campaign_id: "c1", adset_id: "s1", effective_status: "ACTIVE" },
      ]
    },
    async insights(_t, _id, period, level = "campaign") {
      f.calls.push(`insights ${period}`)
      if (level === "adset") return [{ adset_id: "s1", spend: "20", actions: [{ action_type: "lead", value: "4" }] }]
      if (level === "ad")
        return [
          { ad_id: "a1", spend: "10", actions: [{ action_type: "lead", value: "2" }, { action_type: "onsite_conversion.lead_grouped", value: "2" }] },
          { ad_id: "a2", spend: "5" },
        ]
      return [
        {
          campaign_id: "c1",
          spend: "45.10",
          impressions: "9000",
          reach: "5000",
          clicks: "120",
          actions: [
            { action_type: "link_click", value: "120" },
            { action_type: "onsite_conversion.messaging_conversation_started_7d", value: "30" },
          ],
          cost_per_action_type: [{ action_type: "onsite_conversion.messaging_conversation_started_7d", value: "1.503" }],
        },
      ]
    },
  }
  return f
}

describe("Meta Ads, read only", () => {
  let db: Db
  let userId: string
  let other: string
  let acc: string
  let ads: ReturnType<typeof fakeAds>

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ads = fakeAds()
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@x.com', 'x') returning id`)
    ;[{ id: other }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    ;[{ id: acc }] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-1', 'saresclass', $2, now() + interval '60 days') returning id`,
      [userId, encrypt("t", KEY)],
    )
    await saveConnection(db, KEY, userId, "user-token", 60 * 86400, "Dona", [{ id: "act_111", name: "Sares", currency: "BRL" }, { id: "bad", name: "x" }])
  })

  it("stores the login encrypted and the ad accounts; another owner never takes one over", async () => {
    const [c] = await db.query<{ access_token_enc: Uint8Array }>(`select access_token_enc from meta_ads_connections`)
    expect(Buffer.from(c.access_token_enc).toString()).not.toContain("user-token")
    const s = await adsState(db, userId)
    expect(s).toMatchObject({ connected: true, name: "Dona", accounts: [{ id: "act_111", name: "Sares", igAccountId: null }] })
    await saveConnection(db, KEY, other, "other-token", 100, "Outro", [{ id: "act_111", name: "Roubada" }])
    expect((await adsState(db, userId)).accounts[0].name).toBe("Sares")
    expect((await adsState(db, other)).accounts).toEqual([])
  })

  it("links an ad account only to the owner's own connected account", async () => {
    expect(await linkAdAccount(db, userId, "act_111", acc)).toBe(true)
    expect((await adsState(db, userId)).accounts[0].igAccountId).toBe(acc)
    const [{ id: foreign }] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-9', 'outra', $2, now()) returning id`,
      [other, encrypt("t", KEY)],
    )
    expect(await linkAdAccount(db, userId, "act_111", foreign)).toBe(false)
    expect(await linkAdAccount(db, other, "act_111", null)).toBe(false)
  })

  it("reads campaigns with spend, budget and the result that matters, most spend first", async () => {
    const r = await adsReport({ db, ads, encKey: KEY }, userId, "act_111", "last_30d")
    if ("error" in r) throw new Error(r.error)
    expect(ads.calls).toContain("campaigns act_111 user-token")
    expect(ads.calls).toContain("insights last_30d")
    expect(r.totals).toEqual({ spend: 45.1, impressions: 9000, clicks: 120, leads: 0, conversations: 30, costPerLead: null, costPerConversation: 1.5 })
    expect(r.rows.map((c) => c.id)).toEqual(["c1", "c2"])
    expect(r.rows[0]).toMatchObject({
      dailyBudget: 30,
      status: "ACTIVE",
      result: { type: "onsite_conversion.messaging_conversation_started_7d", count: 30, costPer: 1.503 },
    })
    expect(r.rows[1]).toMatchObject({ spend: 0, dailyBudget: null, lifetimeBudget: null, result: null })
    expect(await adsReport({ db, ads, encKey: KEY }, other, "act_111", "today")).toEqual({ error: "not_found" })
    await disconnectAds(db, userId)
    expect((await adsState(db, userId)).connected).toBe(false)
  })

  it("picks the Meta app: Facebook app first, else the unified Instagram one; Login for Business needs an ads config", async () => {
    const app = (id: string, configId?: string) => async () => ({ appId: id, appSecret: "s", configId })
    const none = async () => null
    const saved = (v?: string) => async () => v
    expect(await adsApp({ fb: none, ig: app("ig-classic"), saved: saved() })).toBeNull()
    expect(await adsApp({ fb: none, ig: app("meta", "111"), saved: saved() })).toMatchObject({ appId: "meta", needsConfig: true })
    expect(await adsApp({ fb: none, ig: app("meta", "111"), saved: saved("98765") })).toMatchObject({ appId: "meta", configId: "98765", needsConfig: false, sameAsLogin: false })
    expect(await adsApp({ fb: none, ig: app("meta", "111"), saved: saved("111") })).toMatchObject({ configId: "111", sameAsLogin: true })
    expect(await adsApp({ fb: app("fb"), ig: app("meta", "111"), saved: saved() })).toMatchObject({ appId: "fb", needsConfig: false })
  })

  it("goes down to ad sets and ads, filtered, with cost per lead; lead names are never added up", async () => {
    const sets = await adsReport({ db, ads, encKey: KEY }, userId, "act_111", "last_7d", { level: "adset", campaignId: "c1" })
    if ("error" in sets) throw new Error(sets.error)
    expect(sets.rows.map((x) => x.id)).toEqual(["s1"])
    expect(sets.rows[0]).toMatchObject({ level: "adset", campaignId: "c1", dailyBudget: 20, objective: "CONVERSATIONS", leads: 4, costPerLead: 5 })
    const adsR = await adsReport({ db, ads, encKey: KEY }, userId, "act_111", "last_7d", { level: "ad", adsetId: "s1" })
    if ("error" in adsR) throw new Error(adsR.error)
    expect(adsR.rows.map((x) => [x.id, x.leads, x.costPerLead])).toEqual([
      ["a1", 2, 5],
      ["a2", 0, null],
    ])
    expect(adsR.totals).toMatchObject({ spend: 15, leads: 2, costPerLead: 7.5 })
  })

  it("result falls back to link clicks when there are no conversations or leads", () => {
    expect(resultOf({ actions: [{ action_type: "link_click", value: "5" }] })).toEqual({ type: "link_click", count: 5, costPer: null })
    expect(resultOf(undefined)).toBeNull()
  })

  it("the HTTP client follows pages, asks only to read and never shows the token in errors", async () => {
    const urls: string[] = []
    const fetchFake = (async (input: string | URL) => {
      const u = new URL(String(input))
      urls.push(u.pathname + u.search)
      if (u.pathname.endsWith("/insights")) return new Response(JSON.stringify({ error: { message: "Invalid OAuth access token.", code: 190 } }), { status: 400 })
      if (u.searchParams.get("after")) return new Response(JSON.stringify({ data: [{ id: "c2", name: "B" }] }))
      return new Response(JSON.stringify({ data: [{ id: "c1", name: "A" }], paging: { next: `${u.origin}${u.pathname}?after=x&access_token=secret-token` } }))
    }) as typeof fetch
    const client = httpAds("v26.0", fetchFake)
    expect((await client.campaigns("secret-token", "act_111")).map((c) => c.id)).toEqual(["c1", "c2"])
    expect(urls.every((u) => u.startsWith("/v26.0/act_111/campaigns"))).toBe(true)
    const err = await client.insights("secret-token", "act_111", "today").catch((e) => e)
    expect(err).toBeInstanceOf(AdsError)
    expect(err.kind).toBe("login")
    expect(String(err.message)).not.toContain("secret-token")
  })

  describe("coordinator API", () => {
    let deps: CoordinatorDeps
    const call = (path: string, query = "") =>
      handleCoordinator(deps, { method: "GET", path: path.split("/").filter(Boolean), query: new URLSearchParams(query), body: undefined, authorization: `Bearer ${SECRET}` })
    const body = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

    beforeEach(() => {
      deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), ads }
    })

    it("lists ad accounts, filtered by connected account", async () => {
      const r = await call("/ads/accounts")
      expect(body(r)).toMatchObject({ ok: true, connected: true, adAccounts: [{ id: "act_111", accountId: null }] })
      await linkAdAccount(db, userId, "act_111", acc)
      expect(body(await call("/ads/accounts", `accountId=${acc}`)).adAccounts).toHaveLength(1)
      expect(body(await call("/ads/accounts", "accountId=00000000-0000-0000-0000-000000000000")).adAccounts).toHaveLength(0)
      expect(JSON.stringify(body(r))).not.toContain("user-token")
    })

    it("reports by level, only under the connected account the ad account is linked to", async () => {
      const r = body(await call("/ads/report", "adAccountId=act_111&level=ad&adsetId=s1"))
      expect(r).toMatchObject({ ok: true, level: "ad", adsetId: "s1", totals: { leads: 2 } })
      expect(r.rows).toHaveLength(2)
      expect((await call("/ads/report", "adAccountId=act_111&level=keyword")).status).toBe(422)
      expect((await call("/ads/report", "adAccountId=act_111&level=adset&campaignId=a%20b")).status).toBe(422)
      // not linked yet: asking under an account finds nothing
      expect((await call("/ads/report", `adAccountId=act_111&accountId=${acc}`)).status).toBe(404)
      await linkAdAccount(db, userId, "act_111", acc)
      expect((await call("/ads/report", `adAccountId=act_111&accountId=${acc}`)).status).toBe(200)
      expect(JSON.stringify(r)).not.toContain("user-token")
    })

    it("reads campaigns; validates; reports an expired Meta login without retrying anything", async () => {
      expect(body(await call("/ads/campaigns", "adAccountId=act_111&period=today")).campaigns).toHaveLength(2)
      expect((await call("/ads/campaigns")).status).toBe(422)
      expect((await call("/ads/campaigns", "adAccountId=act_111&period=forever")).status).toBe(422)
      expect((await call("/ads/campaigns", "adAccountId=act_999")).status).toBe(404)
      ads.fail = new AdsError("expired", 190)
      const r = await call("/ads/campaigns", "adAccountId=act_111")
      expect(r.status).toBe(409)
      expect(body(r).error.code).toBe("meta_login_expired")
    })

    it("with only ads_read nothing can be created, and nothing turns on or changes a budget here", async () => {
      const r = await handleCoordinator(deps, {
        method: "POST",
        path: ["ads", "campaigns"],
        query: new URLSearchParams(),
        body: { adAccountId: "act_111", name: "X", objective: "OUTCOME_LEADS" },
        authorization: `Bearer ${SECRET}`,
      })
      expect(r.status).toBe(409)
      expect(body(r).error.code).toBe("meta_write_permission")
      const patch = await handleCoordinator(deps, {
        method: "PATCH",
        path: ["ads", "campaigns", "c1"],
        query: new URLSearchParams(),
        body: { status: "ACTIVE", confirmedByOwner: true },
        authorization: `Bearer ${SECRET}`,
      })
      expect(patch.status).not.toBe(200)
    })
  })
})

describe("Meta Ads, what the login gave", () => {
  const app = { appId: "1", appSecret: "s" }

  it("says permission when the login did not grant ads_read, with what was granted", async () => {
    const ads = fakeAds()
    ads.tokenInfo = async () => ({ type: "USER", scopes: ["public_profile", "business_management"], adAccountIds: [] })
    const r = await discoverAdAccounts(ads, app, "tok")
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe("permission")
    expect(r.detail.step).toBe("granted")
    expect(r.detail.granted).toEqual(["public_profile", "business_management"])
  })

  it("reads the ad accounts picked in the pop-up when /me/adaccounts fails", async () => {
    const ads = fakeAds()
    ads.tokenInfo = async () => ({ type: "SYSTEM_USER", scopes: ["ads_read"], adAccountIds: ["act_222"] })
    ads.me = async () => {
      throw new AdsError("no", 100)
    }
    ads.adAccounts = async () => {
      throw new AdsError("(#200) missing permission access_token=abc", 200)
    }
    const r = await discoverAdAccounts(ads, app, "tok")
    expect(r).toEqual({ ok: true, name: null, accounts: [{ id: "act_222", name: "X" }], scopes: ["ads_read"] })
  })

  it("keeps Meta's message without the token when nothing can be read", async () => {
    const ads = fakeAds()
    ads.tokenInfo = async () => ({ type: "USER", scopes: ["ads_read"], adAccountIds: [] })
    ads.adAccounts = async () => {
      throw new AdsError("(#200) missing permission access_token=abc", 200)
    }
    const r = await discoverAdAccounts(ads, app, "tok")
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toBe("permission")
    expect(r.detail.code).toBe(200)
    expect(r.detail.message).not.toContain("abc")
    ads.adAccounts = async () => []
    const n = await discoverAdAccounts(ads, app, "tok")
    expect(n.ok ? null : n.error).toBe("noaccounts")
  })
})
