// Meta Ads, step 3: the Coordinator creates campaigns, ad sets and ads, always PAUSED.
// Akane's choice (04/12): it builds everything paused; turning on, publishing or raising spend
// waits for her approval (next step). Before any call to Meta the server checks the owner's rules
// (meta-ads-policy.ts): "suggest only" blocks, and a budget above the daily cap is refused even
// paused. Every attempt, done or refused, lands in meta_ads_actions with what was created.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { fail, object, type Actor, type Res } from "./coordinator-agents"
import { AdsError, type AdsClient } from "./meta-ads"
import { decide, getPolicy, logAction } from "./meta-ads-policy"
import { adGate } from "./switches"

export const OBJECTIVES = ["OUTCOME_AWARENESS", "OUTCOME_TRAFFIC", "OUTCOME_ENGAGEMENT", "OUTCOME_LEADS", "OUTCOME_SALES", "OUTCOME_APP_PROMOTION"]
/** Housing, credit, employment, politics: Meta requires them declared; none is the usual case. */
const SPECIAL_CATEGORIES = ["NONE", "HOUSING", "EMPLOYMENT", "FINANCIAL_PRODUCTS_SERVICES", "ISSUES_ELECTIONS_POLITICS"]
const ENUM = /^[A-Z_]{2,60}$/
const META_ID = /^\d{1,30}$/

type Deps = { db: Db; encKey: string; ads: AdsClient }
type Ctx = { adAccountId: string; token: string; currency: string | null }

const ok = (body: Record<string, unknown>): Res => ({ status: 201, body: { ok: true, ...body } })
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null)
const money = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null)
/** small JSON objects passed through to Meta (targeting, promoted object) */
const smallObject = (v: unknown) => {
  const o = object(v)
  return o && JSON.stringify(o).length <= 10_000 ? o : null
}

async function context(deps: Deps, userId: string, body: Record<string, unknown>): Promise<Ctx | Res> {
  const adAccountId = typeof body.adAccountId === "string" ? body.adAccountId : ""
  if (!/^act_\d+$/.test(adAccountId)) return fail(422, "validation", "adAccountId is required, like act_123 (see GET /ads/accounts)")
  const [acc] = await deps.db.query<{ currency: string | null }>(`select currency from meta_ad_accounts where id = $1 and user_id = $2`, [adAccountId, userId])
  if (!acc) return fail(404, "not_found", "ad account not found")
  const [c] = await deps.db.query<{ access_token_enc: Uint8Array; scopes: string[] }>(`select access_token_enc, scopes from meta_ads_connections where user_id = $1`, [userId])
  if (!c) return fail(409, "not_connected", "Meta Ads is not connected (the owner connects it in Anúncios)")
  if (!c.scopes?.includes("ads_management"))
    return fail(409, "meta_write_permission", "the Meta login has no ads_management: the owner connects again with a configuration that includes it")
  return { adAccountId, token: decrypt(c.access_token_enc, deps.encKey), currency: acc.currency }
}

/** The owner's rules for something created paused (it never spends, but its budget must fit the daily cap). */
async function allowed(deps: Deps, actor: Actor, ctx: Ctx, kind: string, payload: Record<string, unknown>, dailyBudget: number | null): Promise<Res | null> {
  const off = await adGate(deps.db, actor.userId, ctx.adAccountId, false)
  if (off) {
    await logAction(deps.db, { userId: actor.userId, adAccountId: ctx.adAccountId, kind, requestedBy: "coordinator", status: "blocked", keyName: actor.keyName, reason: off.code, payload })
    return fail(403, off.code, off.message)
  }
  const policy = await getPolicy(deps.db, actor.userId, ctx.adAccountId)
  const d = decide(policy, { spends: false, dailyBudgetAfter: dailyBudget ?? undefined, daysInMonth: 1 })
  if (d.verdict === "run") return null
  await logAction(deps.db, { userId: actor.userId, adAccountId: ctx.adAccountId, kind, requestedBy: "coordinator", status: "blocked", keyName: actor.keyName, reason: d.reason, payload })
  if (d.reason === "suggest_only") return fail(403, "autonomy_suggest", "the owner set this ad account to 'only reads and suggests'")
  return fail(422, "cap_exceeded", `the daily budget is above the owner's daily cap (${policy.dailyCap} ${ctx.currency ?? ""})`.trim())
}

async function run(deps: Deps, actor: Actor, ctx: Ctx, kind: string, targetType: string, payload: Record<string, unknown>, call: () => Promise<{ id: string }>, reason: string | null): Promise<Res> {
  try {
    const { id } = await call()
    const after = { id, ...payload, status: "PAUSED" }
    const actionId = await logAction(deps.db, { userId: actor.userId, adAccountId: ctx.adAccountId, kind, targetType, targetId: id, requestedBy: "coordinator", status: "done", keyName: actor.keyName, reason: reason ?? undefined, payload, after })
    return ok({ id, status: "PAUSED", actionId })
  } catch (e) {
    const message = e instanceof Error ? e.message.replace(/access_token=[^&\s]+/gi, "access_token=***") : String(e)
    await logAction(deps.db, { userId: actor.userId, adAccountId: ctx.adAccountId, kind, targetType, requestedBy: "coordinator", status: "failed", keyName: actor.keyName, payload, error: message })
    if (e instanceof AdsError) {
      if (e.kind === "login") return fail(409, "meta_login_expired", "the Meta Ads login expired; the owner connects again in Anúncios")
      if (e.kind === "permission") return fail(409, "meta_write_permission", message.slice(0, 200))
      return fail(502, "meta_error", message.slice(0, 300))
    }
    throw e
  }
}

/** POST /ads/campaigns { adAccountId, name, objective, dailyBudget?, specialAdCategories?, reason? } */
export async function createCampaignApi(deps: Deps, actor: Actor, raw: unknown): Promise<Res> {
  const body = object(raw) ?? {}
  const ctx = await context(deps, actor.userId, body)
  if ("status" in ctx) return ctx
  const name = text(body.name, 200)
  if (!name) return fail(422, "validation", "name is required")
  const objective = typeof body.objective === "string" ? body.objective : ""
  if (!OBJECTIVES.includes(objective)) return fail(422, "validation", `objective must be one of ${OBJECTIVES.join(", ")}`)
  const dailyBudget = body.dailyBudget === undefined ? null : money(body.dailyBudget)
  if (body.dailyBudget !== undefined && dailyBudget === null) return fail(422, "validation", "dailyBudget is a positive number in the ad account's currency")
  const special = Array.isArray(body.specialAdCategories) ? body.specialAdCategories : []
  if (!special.every((x) => typeof x === "string" && SPECIAL_CATEGORIES.includes(x))) return fail(422, "validation", `specialAdCategories: ${SPECIAL_CATEGORIES.join(", ")}`)
  const categories = (special as string[]).filter((x) => x !== "NONE")
  const payload = { name, objective, dailyBudget, specialAdCategories: categories }
  const blocked = await allowed(deps, actor, ctx, "create_campaign", payload, dailyBudget)
  if (blocked) return blocked
  const params: Record<string, string> = { name, objective, status: "PAUSED", special_ad_categories: JSON.stringify(categories) }
  // budget on the campaign, or on each ad set (Meta asks to say so since v24)
  if (dailyBudget != null) params.daily_budget = String(Math.round(dailyBudget * 100))
  else params.is_adset_budget_sharing_enabled = "false"
  return run(deps, actor, ctx, "create_campaign", "campaign", payload, () => deps.ads.create(ctx.token, `${ctx.adAccountId}/campaigns`, params), text(body.reason, 500))
}

/**
 * POST /ads/adsets { adAccountId, campaignId, name, optimizationGoal, dailyBudget?, billingEvent?,
 * bidStrategy?, destinationType?, targeting, promotedObject?, startTime?, reason? }
 */
export async function createAdSetApi(deps: Deps, actor: Actor, raw: unknown): Promise<Res> {
  const body = object(raw) ?? {}
  const ctx = await context(deps, actor.userId, body)
  if ("status" in ctx) return ctx
  const campaignId = typeof body.campaignId === "string" && META_ID.test(body.campaignId) ? body.campaignId : null
  if (!campaignId) return fail(422, "validation", "campaignId is required (see GET /ads/report?level=campaign)")
  const name = text(body.name, 200)
  if (!name) return fail(422, "validation", "name is required")
  const enumOf = (k: string, fallback: string | null) => {
    const v = body[k]
    if (v === undefined) return fallback
    return typeof v === "string" && ENUM.test(v) ? v : undefined
  }
  const optimizationGoal = enumOf("optimizationGoal", null)
  const billingEvent = enumOf("billingEvent", "IMPRESSIONS")
  const bidStrategy = enumOf("bidStrategy", "LOWEST_COST_WITHOUT_CAP")
  const destinationType = enumOf("destinationType", null)
  if (!optimizationGoal || billingEvent === undefined || bidStrategy === undefined || destinationType === undefined)
    return fail(422, "validation", "optimizationGoal is required; optimizationGoal, billingEvent, bidStrategy and destinationType are Meta enum names like LEAD_GENERATION")
  const targeting = smallObject(body.targeting)
  if (!targeting) return fail(422, "validation", "targeting is required (a Meta targeting object, e.g. geo_locations and age)")
  const promotedObject = body.promotedObject === undefined ? null : smallObject(body.promotedObject)
  if (body.promotedObject !== undefined && !promotedObject) return fail(422, "validation", "promotedObject must be an object")
  const dailyBudget = body.dailyBudget === undefined ? null : money(body.dailyBudget)
  if (body.dailyBudget !== undefined && dailyBudget === null) return fail(422, "validation", "dailyBudget is a positive number in the ad account's currency")
  const startTime = body.startTime === undefined ? null : typeof body.startTime === "string" && !Number.isNaN(Date.parse(body.startTime)) ? body.startTime : undefined
  if (startTime === undefined) return fail(422, "validation", "startTime must be an ISO date")
  const payload = { campaignId, name, optimizationGoal, billingEvent, bidStrategy, destinationType, dailyBudget, targeting, promotedObject, startTime }
  const blocked = await allowed(deps, actor, ctx, "create_adset", payload, dailyBudget)
  if (blocked) return blocked
  const params: Record<string, string> = {
    name,
    campaign_id: campaignId,
    optimization_goal: optimizationGoal,
    billing_event: billingEvent as string,
    bid_strategy: bidStrategy as string,
    targeting: JSON.stringify(targeting),
    status: "PAUSED",
  }
  if (dailyBudget != null) params.daily_budget = String(Math.round(dailyBudget * 100))
  if (destinationType) params.destination_type = destinationType
  if (promotedObject) params.promoted_object = JSON.stringify(promotedObject)
  if (startTime) params.start_time = startTime
  return run(deps, actor, ctx, "create_adset", "adset", payload, () => deps.ads.create(ctx.token, `${ctx.adAccountId}/adsets`, params), text(body.reason, 500))
}

/**
 * POST /ads/ads { adAccountId, adsetId, name, creativeId? | creative { pageId, instagramUserId?,
 * message, link, imageUrl? | imageHash?, headline?, description?, callToAction? }, reason? }
 * A new creative is created first, then the ad, paused.
 */
export async function createAdApi(deps: Deps, actor: Actor, raw: unknown): Promise<Res> {
  const body = object(raw) ?? {}
  const ctx = await context(deps, actor.userId, body)
  if ("status" in ctx) return ctx
  const adsetId = typeof body.adsetId === "string" && META_ID.test(body.adsetId) ? body.adsetId : null
  if (!adsetId) return fail(422, "validation", "adsetId is required (see GET /ads/report?level=adset)")
  const name = text(body.name, 200)
  if (!name) return fail(422, "validation", "name is required")
  let creativeId = typeof body.creativeId === "string" && META_ID.test(body.creativeId) ? body.creativeId : null
  let spec: Record<string, unknown> | null = null
  if (!creativeId) {
    const c = object(body.creative)
    if (!c) return fail(422, "validation", "creativeId or creative { pageId, message, link, imageUrl or imageHash } is required")
    const pageId = typeof c.pageId === "string" && META_ID.test(c.pageId) ? c.pageId : null
    const message = text(c.message, 5000)
    const link = typeof c.link === "string" && /^https:\/\/\S+$/.test(c.link) ? c.link.slice(0, 1000) : null
    if (!pageId || !message || !link) return fail(422, "validation", "creative needs pageId, message and an https link")
    const imageUrl = typeof c.imageUrl === "string" && /^https:\/\/\S+$/.test(c.imageUrl) ? c.imageUrl.slice(0, 1000) : null
    const imageHash = typeof c.imageHash === "string" && /^[0-9a-f]{8,64}$/i.test(c.imageHash) ? c.imageHash : null
    const cta = c.callToAction === undefined ? null : typeof c.callToAction === "string" && ENUM.test(c.callToAction) ? c.callToAction : undefined
    if (cta === undefined) return fail(422, "validation", "callToAction is a Meta enum like LEARN_MORE or SEND_MESSAGE")
    const linkData: Record<string, unknown> = { message, link }
    if (imageHash) linkData.image_hash = imageHash
    else if (imageUrl) linkData.picture = imageUrl
    const headline = text(c.headline, 255)
    const description = text(c.description, 255)
    if (headline) linkData.name = headline
    if (description) linkData.description = description
    if (cta) linkData.call_to_action = { type: cta, value: { link } }
    spec = { page_id: pageId, link_data: linkData }
    const ig = typeof c.instagramUserId === "string" && META_ID.test(c.instagramUserId) ? c.instagramUserId : null
    if (ig) spec.instagram_user_id = ig
  }
  const payload = { adsetId, name, creativeId, creative: spec }
  const blocked = await allowed(deps, actor, ctx, "create_ad", payload, null)
  if (blocked) return blocked
  return run(
    deps,
    actor,
    ctx,
    "create_ad",
    "ad",
    payload,
    async () => {
      if (!creativeId) creativeId = (await deps.ads.create(ctx.token, `${ctx.adAccountId}/adcreatives`, { name: `${name} (criativo)`, object_story_spec: JSON.stringify(spec) })).id
      return deps.ads.create(ctx.token, `${ctx.adAccountId}/ads`, { name, adset_id: adsetId, creative: JSON.stringify({ creative_id: creativeId }), status: "PAUSED" })
    },
    text(body.reason, 500),
  )
}
