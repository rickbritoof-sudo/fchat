import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { DEFAULT_POLICY, decide, getPolicy, listActions, setPolicy } from "./meta-ads-policy"

const SECRET = "coord-secret-policy"

describe("Meta Ads: autonomy and caps", () => {
  let db: Db
  let userId: string
  let other: string

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@x.com', 'x') returning id`)
    ;[{ id: other }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    await db.query(`insert into meta_ad_accounts (id, user_id, name, currency) values ('act_111', $1, 'Sares', 'BRL')`, [userId])
  })

  it("starts asking before any spend, with small caps", async () => {
    expect(await getPolicy(db, userId, "act_111")).toMatchObject({ ...DEFAULT_POLICY, isDefault: true })
    expect(decide(DEFAULT_POLICY, { spends: false, dailyBudgetAfter: DEFAULT_POLICY.dailyCap })).toEqual({ verdict: "run" })
  })

  it("only the owner of the ad account sets it; caps must make sense; every change is logged", async () => {
    expect(await setPolicy(db, other, "act_111", { autonomy: "auto", dailyCap: 10, monthlyCap: 100 })).toEqual({ ok: false, error: "not_found" })
    expect(await setPolicy(db, userId, "act_111", { autonomy: "boss", dailyCap: 10, monthlyCap: 100 })).toEqual({ ok: false, error: "autonomy" })
    expect(await setPolicy(db, userId, "act_111", { autonomy: "auto", dailyCap: 0, monthlyCap: 100 })).toEqual({ ok: false, error: "caps" })
    expect(await setPolicy(db, userId, "act_111", { autonomy: "auto", dailyCap: 100, monthlyCap: 50 })).toEqual({ ok: false, error: "caps" })
    expect(await setPolicy(db, userId, "act_111", { autonomy: "auto", dailyCap: NaN, monthlyCap: 50 })).toEqual({ ok: false, error: "caps" })
    const r = await setPolicy(db, userId, "act_111", { autonomy: "auto", dailyCap: 40.555, monthlyCap: 900 })
    expect(r.ok && r.policy).toMatchObject({ autonomy: "auto", dailyCap: 40.56, monthlyCap: 900, isDefault: false })
    await setPolicy(db, userId, "act_111", { autonomy: "approve", dailyCap: 20, monthlyCap: 500 })
    const log = await listActions(db, userId, "act_111")
    expect(log.map((a) => [a.kind, a.status, a.requestedBy])).toEqual([
      ["policy", "done", "owner"],
      ["policy", "done", "owner"],
    ])
    expect(log[0]).toMatchObject({ before: { autonomy: "auto", dailyCap: 40.56 }, after: { autonomy: "approve", dailyCap: 20, monthlyCap: 500 } })
    expect(log[1].before).toBeNull()
  })

  it("decides by level and caps, the caps holding even in autonomous mode", () => {
    const p = { autonomy: "approve" as const, dailyCap: 50, monthlyCap: 1000 }
    expect(decide({ ...p, autonomy: "suggest" }, { spends: false })).toEqual({ verdict: "blocked", reason: "suggest_only" })
    expect(decide(p, { spends: false })).toEqual({ verdict: "run" })
    expect(decide(p, { spends: true, dailyBudgetAfter: 30 })).toEqual({ verdict: "ask" })
    expect(decide({ ...p, autonomy: "auto" }, { spends: true, dailyBudgetAfter: 30 })).toEqual({ verdict: "run" })
    expect(decide({ ...p, autonomy: "auto" }, { spends: true, dailyBudgetAfter: 60 })).toEqual({ verdict: "blocked", reason: "daily_cap" })
    expect(decide({ ...p, autonomy: "auto" }, { spends: true, dailyBudgetAfter: 40, daysInMonth: 30 })).toEqual({ verdict: "blocked", reason: "monthly_cap" })
  })

  it("the Coordinator reads the policy and the log, and cannot change them", async () => {
    const deps: CoordinatorDeps = { db, secret: SECRET, ai: {} as AiClient, encKey: "k", version: "t", limiter: new RateLimiter() }
    const call = (method: string, path: string, query = "") =>
      handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(query), body: { autonomy: "auto", confirmedByOwner: true }, authorization: `Bearer ${SECRET}` })
    const r = await call("GET", "/ads/policy", "adAccountId=act_111")
    expect(r.body).toMatchObject({ ok: true, policy: { autonomy: "approve", currency: "BRL", isDefault: true } })
    expect((await call("GET", "/ads/policy", "adAccountId=act_999")).status).toBe(404)
    expect((await call("GET", "/ads/actions", "adAccountId=act_111")).body).toMatchObject({ ok: true, actions: [] })
    expect((await call("POST", "/ads/policy", "adAccountId=act_111")).status).toBe(404)
    expect((await call("PATCH", "/ads/policy", "adAccountId=act_111")).status).not.toBe(200)
  })
})
