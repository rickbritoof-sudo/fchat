// Coordinator API, Meta Ads: READ ONLY. The ad accounts the owner connected and, for one of
// them, campaigns with spend and results for a period, read live from Meta. There is no
// endpoint that creates, changes, pauses or turns on anything in Ads.

import type { Db } from "./db"
import { env } from "./env"
import { fail, type Res } from "./coordinator-agents"
import { ADS_PERIODS, AdsError, adsReport, adsState, httpAds, type AdsClient, type AdsPeriod } from "./meta-ads"

const ok = (body: Record<string, unknown>): Res => ({ status: 200, body: { ok: true, ...body } })

export async function adAccountsRead(db: Db, userId: string, q: URLSearchParams): Promise<Res> {
  const s = await adsState(db, userId)
  const accountId = q.get("accountId")
  return ok({
    connected: s.connected,
    expiresAt: s.expiresAt,
    // with accountId, only the ad accounts linked to that connected account
    adAccounts: s.accounts
      .filter((a) => !accountId || a.igAccountId === accountId)
      .map((a) => ({ id: a.id, name: a.name, currency: a.currency, accountId: a.igAccountId, status: a.status })),
  })
}

export async function adCampaignsRead(deps: { db: Db; encKey: string; ads?: AdsClient }, userId: string, q: URLSearchParams): Promise<Res> {
  const id = q.get("adAccountId") ?? ""
  if (!/^act_\d+$/.test(id)) return fail(422, "validation", "adAccountId is required, like act_123 (see GET /ads/accounts)")
  const period = (q.get("period") ?? "last_7d") as AdsPeriod
  if (!ADS_PERIODS.includes(period)) return fail(422, "validation", `period must be one of ${ADS_PERIODS.join(", ")}`)
  try {
    const r = await adsReport({ db: deps.db, encKey: deps.encKey, ads: deps.ads ?? httpAds(env.apiVersion()) }, userId, id, period)
    if ("error" in r) return r.error === "not_found" ? fail(404, "not_found", "ad account not found") : fail(409, "not_connected", "Meta Ads is not connected (the owner connects it in Anúncios)")
    return ok(r)
  } catch (e) {
    if (e instanceof AdsError) {
      if (e.kind === "login") return fail(409, "meta_login_expired", "the Meta Ads login expired; the owner connects again in Anúncios")
      if (e.kind === "permission") return fail(409, "meta_permission", "the ads_read permission is missing for this ad account")
      return fail(502, "meta_error", e.message.slice(0, 200))
    }
    throw e
  }
}
