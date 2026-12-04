// Coordinator API, Meta Ads: reading. The ad accounts the owner connected and, for one of
// them, campaigns, ad sets or ads with spend, leads, conversations and cost per each, for a
// period, read live from Meta. Creating (always paused) is in meta-ads-write.ts; nothing here
// turns on, publishes or changes a budget.

import type { Db } from "./db"
import { env } from "./env"
import { fail, object, type Actor, type Res } from "./coordinator-agents"
import { ADS_LEVELS, ADS_PERIODS, AdsError, adsReport, adsState, httpAds, type AdsClient, type AdsLevel, type AdsPeriod } from "./meta-ads"
import { getPolicy, linkAdAccountLogged, listActions } from "./meta-ads-policy"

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

type AdsDeps = { db: Db; encKey: string; ads?: AdsClient }

/** GET /ads/campaigns: kept as it was (campaign level, rows under "campaigns"). */
export async function adCampaignsRead(deps: AdsDeps, userId: string, q: URLSearchParams): Promise<Res> {
  const r = await adReportRead(deps, userId, q, "campaign")
  if (r.status !== 200) return r
  const { rows, ...rest } = r.body as Record<string, unknown>
  return { status: 200, body: { ...rest, campaigns: rows } }
}

/**
 * GET /ads/report?adAccountId=act_..&period=last_7d&level=campaign|adset|ad[&campaignId][&adsetId][&accountId]
 * With accountId, the ad account must be linked to that connected account: one account's
 * numbers never come back under another's.
 */
export async function adReportRead(deps: AdsDeps, userId: string, q: URLSearchParams, fixedLevel?: AdsLevel): Promise<Res> {
  const id = q.get("adAccountId") ?? ""
  if (!/^act_\d+$/.test(id)) return fail(422, "validation", "adAccountId is required, like act_123 (see GET /ads/accounts)")
  const period = (q.get("period") ?? "last_7d") as AdsPeriod
  if (!ADS_PERIODS.includes(period)) return fail(422, "validation", `period must be one of ${ADS_PERIODS.join(", ")}`)
  const level = (fixedLevel ?? q.get("level") ?? "campaign") as AdsLevel
  if (!ADS_LEVELS.includes(level)) return fail(422, "validation", `level must be one of ${ADS_LEVELS.join(", ")}`)
  const campaignId = q.get("campaignId")
  const adsetId = q.get("adsetId")
  for (const v of [campaignId, adsetId]) if (v !== null && !/^\w{1,30}$/.test(v)) return fail(422, "validation", "campaignId and adsetId are Meta ids (see level=campaign / level=adset)")
  const accountId = q.get("accountId")
  try {
    const r = await adsReport({ db: deps.db, encKey: deps.encKey, ads: deps.ads ?? httpAds(env.apiVersion()) }, userId, id, period, { level, campaignId, adsetId })
    if ("error" in r) return r.error === "not_found" ? fail(404, "not_found", "ad account not found") : fail(409, "not_connected", "Meta Ads is not connected (the owner connects it in Anúncios)")
    if (accountId && r.igAccountId !== accountId) return fail(404, "not_found", "this ad account is not linked to that account")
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

/**
 * GET /ads/policy?adAccountId=: what the owner allows in this ad account (autonomy and caps).
 * Read only here: only the owner changes it, on the Anúncios page.
 */
export async function adPolicyRead(db: Db, userId: string, q: URLSearchParams): Promise<Res> {
  const id = q.get("adAccountId") ?? ""
  if (!/^act_\d+$/.test(id)) return fail(422, "validation", "adAccountId is required, like act_123 (see GET /ads/accounts)")
  const [acc] = await db.query<{ currency: string | null; ig_account_id: string | null }>(`select currency, ig_account_id from meta_ad_accounts where id = $1 and user_id = $2`, [id, userId])
  if (!acc) return fail(404, "not_found", "ad account not found")
  return ok({ policy: { ...(await getPolicy(db, userId, id)), currency: acc.currency, igAccountId: acc.ig_account_id } })
}

/** GET /ads/actions?adAccountId=&limit=: the log of changes asked for or made, newest first. */
export async function adActionsRead(db: Db, userId: string, q: URLSearchParams): Promise<Res> {
  const id = q.get("adAccountId") ?? ""
  if (!/^act_\d+$/.test(id)) return fail(422, "validation", "adAccountId is required, like act_123 (see GET /ads/accounts)")
  const [acc] = await db.query(`select 1 from meta_ad_accounts where id = $1 and user_id = $2`, [id, userId])
  if (!acc) return fail(404, "not_found", "ad account not found")
  return ok({ actions: await listActions(db, userId, id, Number(q.get("limit")) || 50) })
}

/**
 * POST /ads/accounts/{adAccountId}/link { accountId: uuid | null, reason? }: links the ad account to
 * one of the owner's connected accounts (null unlinks). Logged with the key's name. Linking an
 * account to an AI agent is another thing and still needs the owner's yes.
 */
export async function adLinkApi(db: Db, actor: Actor, adAccountId: string, raw: unknown): Promise<Res> {
  const body = object(raw) ?? {}
  if (!/^act_\d+$/.test(adAccountId)) return fail(422, "validation", "the ad account id looks like act_123")
  const accountId = body.accountId
  if (accountId !== null && (typeof accountId !== "string" || !/^[0-9a-f-]{36}$/i.test(accountId)))
    return fail(422, "validation", "accountId is a connected account id (GET /accounts), or null to unlink")
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : undefined
  const r = await linkAdAccountLogged(db, actor.userId, adAccountId, accountId, { requestedBy: "coordinator", keyName: actor.keyName, reason })
  if (!r.ok) return fail(404, r.error, r.error === "not_found" ? "ad account not found" : "connected account not found")
  return ok({ adAccountId, accountId: r.after, previousAccountId: r.before })
}
