// Meta Ads, step 1: READ ONLY. The owner connects a Facebook login with ads_read; Plugchat
// lists the ad accounts it sees and reads campaigns, spend and results straight from the
// Marketing API, for a period. Nothing is created, changed, paused or turned on in Ads:
// any write (campaign, budget) is a later step and needs the owner's explicit approval.
//
// Each ad account is linked by the owner to one connected account (ig_accounts), so the
// numbers of one account never mix with another's.

import type { Db } from "./db"
import { decrypt, encrypt } from "./crypto"
import { fbApp, getSetting, igApp, setSetting } from "./config"

/**
 * Asked for when the app has no Login for Business configuration. ads_management lets the
 * Coordinator create things paused; turning on or spending still goes through the owner's
 * rules (meta-ads-policy.ts).
 */
export const ADS_SCOPES = ["ads_read", "ads_management"]
export const ADS_PERIODS = ["today", "last_7d", "last_30d"] as const
export type AdsPeriod = (typeof ADS_PERIODS)[number]
/** The report goes down Meta's tree: campaigns, their ad sets, their ads. */
export const ADS_LEVELS = ["campaign", "adset", "ad"] as const
export type AdsLevel = (typeof ADS_LEVELS)[number]

export type MetaAdAccount = { id: string; name: string; currency?: string; timezone_name?: string; account_status?: number }
export type MetaCampaign = {
  id: string
  name: string
  status?: string
  effective_status?: string
  objective?: string
  daily_budget?: string
  lifetime_budget?: string
}
export type MetaAdSet = {
  id: string
  name: string
  campaign_id?: string
  status?: string
  effective_status?: string
  optimization_goal?: string
  daily_budget?: string
  lifetime_budget?: string
}
export type MetaAd = { id: string; name: string; campaign_id?: string; adset_id?: string; status?: string; effective_status?: string }
type ActionStat = { action_type: string; value: string }
export type MetaInsight = {
  campaign_id?: string
  campaign_name?: string
  adset_id?: string
  ad_id?: string
  spend?: string
  impressions?: string
  reach?: string
  clicks?: string
  actions?: ActionStat[]
  cost_per_action_type?: ActionStat[]
}

/** What Meta says the login granted (debug_token). Never includes the token itself. */
export type TokenInfo = { type?: string; scopes: string[]; adAccountIds: string[] }

export interface AdsClient {
  me(token: string): Promise<{ id: string; name?: string }>
  /** debug_token with the app's own token: which permissions and which ad accounts were granted */
  tokenInfo(appId: string, appSecret: string, token: string): Promise<TokenInfo>
  adAccount(token: string, id: string): Promise<MetaAdAccount>
  adAccounts(token: string): Promise<MetaAdAccount[]>
  campaigns(token: string, adAccountId: string): Promise<MetaCampaign[]>
  adsets(token: string, adAccountId: string): Promise<MetaAdSet[]>
  ads(token: string, adAccountId: string): Promise<MetaAd[]>
  insights(token: string, adAccountId: string, period: AdsPeriod, level?: AdsLevel): Promise<MetaInsight[]>
  /** A write (POST) to the Marketing API; returns the id Meta gives. Only meta-ads-write.ts calls it. */
  create(token: string, path: string, params: Record<string, string>): Promise<{ id: string }>
  /** Changes a campaign, ad set or ad (status, daily_budget). Only meta-ads-manage.ts calls it, after the owner's rules. */
  update(token: string, id: string, params: Record<string, string>): Promise<void>
}

export class AdsError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message)
  }
  /** 190 = expired or revoked login; 200/10 = permission missing */
  get kind(): "login" | "permission" | "other" {
    if (this.code === 190) return "login"
    if (this.code === 200 || this.code === 10 || this.code === 294) return "permission"
    return "other"
  }
}

export function httpAds(apiVersion: string, fetchImpl: typeof fetch = fetch): AdsClient {
  const base = `https://graph.facebook.com/${apiVersion}`
  async function get<T>(token: string, path: string, params: Record<string, string> = {}): Promise<T[]> {
    const out: T[] = []
    let url: URL | null = new URL(`${base}/${path}`)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    url.searchParams.set("limit", "100")
    url.searchParams.set("access_token", token)
    // a few pages at most: a clinic has a handful of campaigns
    for (let page = 0; url && page < 5; page++) {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) })
      const json = (await res.json().catch(() => ({}))) as { data?: T[]; paging?: { next?: string }; error?: { message?: string; code?: number } }
      // the message never carries the token: it is Meta's own text
      if (!res.ok || json.error) throw new AdsError(json.error?.message ?? `HTTP ${res.status}`, json.error?.code)
      out.push(...(json.data ?? []))
      url = json.paging?.next ? new URL(json.paging.next) : null
    }
    return out
  }
  return {
    async me(token) {
      const res = await fetchImpl(`${base}/me?fields=id,name&access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(20_000) })
      const json = (await res.json().catch(() => ({}))) as { id?: string; name?: string; error?: { message?: string; code?: number } }
      if (!res.ok || !json.id) throw new AdsError(json.error?.message ?? `HTTP ${res.status}`, json.error?.code)
      return { id: json.id, name: json.name }
    },
    async tokenInfo(appId, appSecret, token) {
      const url = new URL(`${base}/debug_token`)
      url.searchParams.set("input_token", token)
      url.searchParams.set("access_token", `${appId}|${appSecret}`)
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) })
      const json = (await res.json().catch(() => ({}))) as {
        data?: { type?: string; scopes?: string[]; granular_scopes?: { scope: string; target_ids?: string[] }[] }
        error?: { message?: string; code?: number }
      }
      if (!res.ok || !json.data) throw new AdsError(json.error?.message ?? `HTTP ${res.status}`, json.error?.code)
      const ids = (json.data.granular_scopes ?? [])
        .filter((g) => g.scope === "ads_read" || g.scope === "ads_management")
        .flatMap((g) => g.target_ids ?? [])
        .map((id) => (id.startsWith("act_") ? id : `act_${id}`))
      return { type: json.data.type, scopes: json.data.scopes ?? [], adAccountIds: [...new Set(ids)] }
    },
    async adAccount(token, id) {
      const res = await fetchImpl(`${base}/${id}?fields=id,name,currency,timezone_name,account_status&access_token=${encodeURIComponent(token)}`, {
        signal: AbortSignal.timeout(20_000),
      })
      const json = (await res.json().catch(() => ({}))) as MetaAdAccount & { error?: { message?: string; code?: number } }
      if (!res.ok || json.error || !json.id) throw new AdsError(json.error?.message ?? `HTTP ${res.status}`, json.error?.code)
      return { id: json.id, name: json.name, currency: json.currency, timezone_name: json.timezone_name, account_status: json.account_status }
    },
    adAccounts: (token) => get<MetaAdAccount>(token, "me/adaccounts", { fields: "id,name,currency,timezone_name,account_status" }),
    campaigns: (token, id) => get<MetaCampaign>(token, `${id}/campaigns`, { fields: "id,name,status,effective_status,objective,daily_budget,lifetime_budget" }),
    async create(token, path, params) {
      const body = new URLSearchParams(params)
      body.set("access_token", token)
      const res = await fetchImpl(`${base}/${path}`, { method: "POST", body, signal: AbortSignal.timeout(30_000) })
      const json = (await res.json().catch(() => ({}))) as { id?: string; error?: { message?: string; code?: number; error_user_msg?: string } }
      if (!res.ok || json.error || !json.id) throw new AdsError(json.error?.error_user_msg ?? json.error?.message ?? `HTTP ${res.status}`, json.error?.code)
      return { id: json.id }
    },
    async update(token, id, params) {
      const body = new URLSearchParams(params)
      body.set("access_token", token)
      const res = await fetchImpl(`${base}/${id}`, { method: "POST", body, signal: AbortSignal.timeout(30_000) })
      const json = (await res.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string; code?: number; error_user_msg?: string } }
      if (!res.ok || json.error || json.success === false) throw new AdsError(json.error?.error_user_msg ?? json.error?.message ?? `HTTP ${res.status}`, json.error?.code)
    },
    adsets: (token, id) =>
      get<MetaAdSet>(token, `${id}/adsets`, { fields: "id,name,campaign_id,status,effective_status,optimization_goal,daily_budget,lifetime_budget" }),
    ads: (token, id) => get<MetaAd>(token, `${id}/ads`, { fields: "id,name,campaign_id,adset_id,status,effective_status" }),
    insights: (token, id, period, level = "campaign") =>
      get<MetaInsight>(token, `${id}/insights`, {
        level,
        date_preset: period,
        fields: "campaign_id,adset_id,ad_id,spend,impressions,reach,clicks,actions,cost_per_action_type",
      }),
  }
}

// ─── which Meta app and login ───────────────────────────────────────────

/**
 * The Meta app used to log in for Ads: the Facebook app when it is set (Conectar › Facebook),
 * otherwise the Instagram one when it uses the unified login (Facebook Login for Business),
 * because then it is the same Meta app. configId is a Login for Business configuration with
 * ads_read: META_ADS_CONFIG_ID, or the one saved on the Anúncios page. It is not a secret.
 */
type AppSource = { appId: string; appSecret: string; configId?: string }
export async function adsApp(
  load: { fb: () => Promise<AppSource | null>; ig: () => Promise<AppSource | null>; saved: () => Promise<string | undefined> } = {
    fb: fbApp,
    ig: igApp,
    saved: async () => (await getSetting("meta_ads_config_id"))?.value,
  },
): Promise<{ appId: string; appSecret: string; configId?: string; needsConfig: boolean; sameAsLogin: boolean } | null> {
  const fb = await load.fb().catch(() => null)
  const ig = fb ? null : await load.ig().catch(() => null)
  const app = fb ?? (ig?.configId ? ig : null)
  if (!app) return null
  const configId = process.env.META_ADS_CONFIG_ID?.trim() || (await load.saved()) || undefined
  // an app on Login for Business takes permissions only from a configuration
  const business = !!app.configId
  // the Instagram/Facebook login configuration grants no ads permission: easy to paste by mistake
  const sameAsLogin = !!configId && configId === app.configId
  return { appId: app.appId, appSecret: app.appSecret, configId, needsConfig: business && !configId, sameAsLogin }
}

export const validConfigId = (v: string) => /^\d{5,25}$/.test(v)

export async function saveAdsConfigId(value: string): Promise<boolean> {
  const v = value.replace(/\s/g, "")
  if (v && !validConfigId(v)) return false
  await setSetting("meta_ads_config_id", v)
  return true
}

// ─── connecting ──────────────────────────────────────────────────────────

export type ConnectOutcome =
  | { ok: true; name: string | null; accounts: MetaAdAccount[]; scopes: string[] }
  | { ok: false; error: "permission" | "noaccounts" | "login" | "other"; detail: ConnectDetail }

/** Kept for the page, so the owner sees what Meta answered. No token in it. */
export type ConnectDetail = { at: string; step: string; code: number | null; message: string; tokenType: string | null; granted: string[] }

/**
 * After the login: what was granted, then the ad accounts. With Facebook Login for Business
 * the person picks the ad accounts in the pop-up; Meta lists them in the grant itself
 * (granular scopes), so they are read one by one when /me/adaccounts gives nothing.
 */
export async function discoverAdAccounts(ads: AdsClient, app: { appId: string; appSecret: string }, token: string): Promise<ConnectOutcome> {
  const detail = (step: string, e: unknown, info?: TokenInfo): ConnectDetail => ({
    at: new Date().toISOString(),
    step,
    code: e instanceof AdsError ? (e.code ?? null) : null,
    message: (e instanceof Error ? e.message : String(e ?? "")).replace(/access_token=[^&\s]+/gi, "access_token=***").slice(0, 300),
    tokenType: info?.type ?? null,
    granted: info?.scopes ?? [],
  })
  let info: TokenInfo | undefined
  try {
    info = await ads.tokenInfo(app.appId, app.appSecret, token)
  } catch (e) {
    return { ok: false, error: "other", detail: detail("debug_token", e) }
  }
  if (!info.scopes.includes("ads_read") && !info.scopes.includes("ads_management")) {
    return { ok: false, error: "permission", detail: detail("granted", "ads_read was not granted by this login", info) }
  }
  let name: string | null = null
  try {
    name = (await ads.me(token)).name ?? null
  } catch {
    // a system-user token may not have a name: not a reason to stop
  }
  let accounts: MetaAdAccount[] = []
  let listError: unknown = null
  try {
    accounts = await ads.adAccounts(token)
  } catch (e) {
    listError = e
  }
  const known = new Set(accounts.map((a) => a.id))
  for (const id of info.adAccountIds) {
    if (known.has(id)) continue
    try {
      accounts.push(await ads.adAccount(token, id))
    } catch (e) {
      listError ??= e
    }
  }
  if (accounts.length) return { ok: true, name, accounts, scopes: info.scopes.filter((x) => x === "ads_read" || x === "ads_management") }
  if (listError) {
    const kind = listError instanceof AdsError ? listError.kind : "other"
    return { ok: false, error: kind === "login" ? "login" : kind === "permission" ? "permission" : "other", detail: detail("ad_accounts", listError, info) }
  }
  return { ok: false, error: "noaccounts", detail: detail("ad_accounts", "no ad account in this login", info) }
}

export async function saveConnectDetail(d: ConnectDetail | null) {
  await setSetting("meta_ads_last_error", d ? JSON.stringify(d) : "")
}

export async function lastConnectDetail(): Promise<ConnectDetail | null> {
  const v = (await getSetting("meta_ads_last_error"))?.value
  if (!v) return null
  try {
    return JSON.parse(v) as ConnectDetail
  } catch {
    return null
  }
}

// ─── storage ─────────────────────────────────────────────────────────────

export async function saveConnection(
  db: Db,
  encKey: string,
  userId: string,
  token: string,
  expiresInSec: number,
  name: string | null,
  accounts: MetaAdAccount[],
  /** what Meta granted (debug_token); decides whether the Coordinator may create */
  scopes: string[] = ["ads_read"],
) {
  await db.query(
    `insert into meta_ads_connections (user_id, access_token_enc, token_expires_at, scopes, meta_user_name)
     values ($1, $2, now() + make_interval(secs => $3), $4, $5)
     on conflict (user_id) do update set access_token_enc = excluded.access_token_enc, token_expires_at = excluded.token_expires_at,
       scopes = excluded.scopes, meta_user_name = excluded.meta_user_name, updated_at = now()`,
    [userId, encrypt(token, encKey), expiresInSec, scopes, name],
  )
  for (const a of accounts) {
    if (!/^act_\d+$/.test(a.id)) continue
    // another owner's ad account is never taken over
    await db.query(
      `insert into meta_ad_accounts (id, user_id, name, currency, timezone, account_status) values ($1, $2, $3, $4, $5, $6)
       on conflict (id) do update set name = excluded.name, currency = excluded.currency, timezone = excluded.timezone,
         account_status = excluded.account_status, updated_at = now()
       where meta_ad_accounts.user_id = excluded.user_id`,
      [a.id, userId, a.name ?? "", a.currency ?? null, a.timezone_name ?? null, a.account_status ?? null],
    )
  }
}

export type AdsState = {
  connected: boolean
  name: string | null
  expiresAt: Date | null
  /** the login granted ads_management: the Coordinator may create things paused */
  canCreate: boolean
  accounts: { id: string; name: string; currency: string | null; igAccountId: string | null; status: number | null }[]
}

export async function adsState(db: Db, userId: string): Promise<AdsState> {
  const [c] = await db.query<{ meta_user_name: string | null; token_expires_at: Date | null; scopes: string[] }>(
    `select meta_user_name, token_expires_at, scopes from meta_ads_connections where user_id = $1`,
    [userId],
  )
  const accounts = await db.query<AdsState["accounts"][number]>(
    `select id, name, currency, ig_account_id "igAccountId", account_status status from meta_ad_accounts where user_id = $1 order by name, id`,
    [userId],
  )
  return { connected: !!c, name: c?.meta_user_name ?? null, expiresAt: c?.token_expires_at ?? null, canCreate: !!c?.scopes?.includes("ads_management"), accounts }
}

/** Links an ad account to one of the owner's connected accounts (or unlinks it with null). */
export async function linkAdAccount(db: Db, userId: string, adAccountId: string, igAccountId: string | null): Promise<boolean> {
  if (igAccountId) {
    const [own] = await db.query(`select 1 from ig_accounts where id = $1 and user_id = $2`, [igAccountId, userId])
    if (!own) return false
  }
  const rows = await db.query(`update meta_ad_accounts set ig_account_id = $3, updated_at = now() where id = $1 and user_id = $2 returning id`, [
    adAccountId,
    userId,
    igAccountId,
  ])
  return rows.length > 0
}

export async function disconnectAds(db: Db, userId: string) {
  await db.query(`delete from meta_ads_connections where user_id = $1`, [userId])
  await db.query(`delete from meta_ad_accounts where user_id = $1`, [userId])
}

// ─── report ──────────────────────────────────────────────────────────────

/** What counts as a "result" here: the action people take from a clinic's ads, in this order. */
const RESULT_ACTIONS = [
  "onsite_conversion.messaging_conversation_started_7d",
  "lead",
  "onsite_conversion.lead_grouped",
  "offsite_conversion.fb_pixel_lead",
  "link_click",
]

export type CampaignRow = {
  level: AdsLevel
  id: string
  name: string
  /** the campaign (and ad set) it belongs to; for a campaign, its own id */
  campaignId: string | null
  adsetId: string | null
  status: string | null
  /** campaign objective, or the ad set's optimization goal */
  objective: string | null
  /** in the account's currency, already divided from cents; null when the budget is on the ad sets */
  dailyBudget: number | null
  lifetimeBudget: number | null
  spend: number
  impressions: number
  reach: number
  clicks: number
  result: { type: string; count: number; costPer: number | null } | null
  /** leads (form or site) and conversations started in Direct/WhatsApp/Messenger, with spend ÷ count */
  leads: number
  conversations: number
  costPerLead: number | null
  costPerConversation: number | null
}

export type AdsReport = {
  adAccountId: string
  name: string
  currency: string | null
  igAccountId: string | null
  period: AdsPeriod
  level: AdsLevel
  /** the filter used, when the rows are the ad sets or ads of one campaign / ad set */
  campaignId: string | null
  adsetId: string | null
  /** reach is per row only: the same person can see several, so it is not added up */
  totals: {
    spend: number
    impressions: number
    clicks: number
    leads: number
    conversations: number
    costPerLead: number | null
    costPerConversation: number | null
  }
  rows: CampaignRow[]
}

const num = (v: string | undefined) => (v === undefined || v === "" ? 0 : Number(v) || 0)

const CONVERSATION_ACTION = "onsite_conversion.messaging_conversation_started_7d"
/** Meta counts a lead under several names; the first one present is used, never added up. */
const LEAD_ACTIONS = ["lead", "onsite_conversion.lead_grouped", "offsite_conversion.fb_pixel_lead"]

function countOf(i: MetaInsight | undefined, types: string[]): number {
  for (const type of types) {
    const v = num(i?.actions?.find((x) => x.action_type === type)?.value)
    if (v > 0) return v
  }
  return 0
}
const costPer = (spend: number, n: number) => (n > 0 ? Math.round((spend / n) * 100) / 100 : null)

export function resultOf(i: MetaInsight | undefined): CampaignRow["result"] {
  for (const type of RESULT_ACTIONS) {
    const a = i?.actions?.find((x) => x.action_type === type)
    if (a && num(a.value) > 0) {
      const c = i?.cost_per_action_type?.find((x) => x.action_type === type)
      return { type, count: num(a.value), costPer: c ? num(c.value) : null }
    }
  }
  return null
}

export type AdsDeps = { db: Db; ads: AdsClient; encKey: string }

/**
 * One ad account's campaigns, ad sets or ads with their numbers for the period, read live
 * from Meta. Ad sets and ads can be narrowed to one campaign or one ad set.
 */
export async function adsReport(
  deps: AdsDeps,
  userId: string,
  adAccountId: string,
  period: AdsPeriod,
  opts: { level?: AdsLevel; campaignId?: string | null; adsetId?: string | null } = {},
): Promise<AdsReport | { error: "not_connected" | "not_found" }> {
  const { db } = deps
  const level = opts.level ?? "campaign"
  const [acc] = await db.query<{ id: string; name: string; currency: string | null; ig_account_id: string | null }>(
    `select id, name, currency, ig_account_id from meta_ad_accounts where id = $1 and user_id = $2`,
    [adAccountId, userId],
  )
  if (!acc) return { error: "not_found" }
  const [c] = await db.query<{ access_token_enc: Uint8Array }>(`select access_token_enc from meta_ads_connections where user_id = $1`, [userId])
  if (!c) return { error: "not_connected" }
  const token = decrypt(c.access_token_enc, deps.encKey)
  type Item = { id: string; name: string; campaignId: string | null; adsetId: string | null; status: string | null; objective: string | null; daily?: string; lifetime?: string }
  const listed: Promise<Item[]> =
    level === "campaign"
      ? deps.ads.campaigns(token, acc.id).then((l) =>
          l.map((x) => ({ id: x.id, name: x.name, campaignId: x.id, adsetId: null, status: x.effective_status ?? x.status ?? null, objective: x.objective ?? null, daily: x.daily_budget, lifetime: x.lifetime_budget })),
        )
      : level === "adset"
        ? deps.ads.adsets(token, acc.id).then((l) =>
            l.map((x) => ({ id: x.id, name: x.name, campaignId: x.campaign_id ?? null, adsetId: x.id, status: x.effective_status ?? x.status ?? null, objective: x.optimization_goal ?? null, daily: x.daily_budget, lifetime: x.lifetime_budget })),
          )
        : deps.ads.ads(token, acc.id).then((l) =>
            l.map((x) => ({ id: x.id, name: x.name, campaignId: x.campaign_id ?? null, adsetId: x.adset_id ?? null, status: x.effective_status ?? x.status ?? null, objective: null })),
          )
  const [items, insights] = await Promise.all([listed, deps.ads.insights(token, acc.id, period, level)])
  const keyOf = (i: MetaInsight) => (level === "campaign" ? i.campaign_id : level === "adset" ? i.adset_id : i.ad_id)
  const byId = new Map(insights.map((i) => [keyOf(i), i]))
  const campaignId = level === "campaign" ? null : (opts.campaignId ?? null)
  const adsetId = level === "ad" ? (opts.adsetId ?? null) : null
  const rows: CampaignRow[] = items
    .filter((x) => (!campaignId || x.campaignId === campaignId) && (!adsetId || x.adsetId === adsetId))
    .map((x) => {
      const i = byId.get(x.id)
      const spend = num(i?.spend)
      const leads = countOf(i, LEAD_ACTIONS)
      const conversations = countOf(i, [CONVERSATION_ACTION])
      return {
        level,
        id: x.id,
        name: x.name,
        campaignId: x.campaignId,
        adsetId: x.adsetId,
        status: x.status,
        objective: x.objective,
        dailyBudget: x.daily ? num(x.daily) / 100 : null,
        lifetimeBudget: x.lifetime ? num(x.lifetime) / 100 : null,
        spend,
        impressions: num(i?.impressions),
        reach: num(i?.reach),
        clicks: num(i?.clicks),
        result: resultOf(i),
        leads,
        conversations,
        costPerLead: costPer(spend, leads),
        costPerConversation: costPer(spend, conversations),
      }
    })
  // spend first: what costs money is what the owner wants to see
  rows.sort((a, b) => b.spend - a.spend || a.name.localeCompare(b.name))
  const sum = (k: "spend" | "impressions" | "clicks" | "leads" | "conversations") => Math.round(rows.reduce((s, r) => s + r[k], 0) * 100) / 100
  const spend = sum("spend")
  return {
    adAccountId: acc.id,
    name: acc.name,
    currency: acc.currency,
    igAccountId: acc.ig_account_id,
    period,
    level,
    campaignId,
    adsetId,
    totals: {
      spend,
      impressions: sum("impressions"),
      clicks: sum("clicks"),
      leads: sum("leads"),
      conversations: sum("conversations"),
      costPerLead: costPer(spend, sum("leads")),
      costPerConversation: costPer(spend, sum("conversations")),
    },
    rows,
  }
}
