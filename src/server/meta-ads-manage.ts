// Meta Ads, step 4: turning things on or off and changing daily budgets, under the owner's rules.
//
// Pausing, and lowering a budget, never spend more: they run at once (except in "suggest only").
// Turning on and raising a budget can spend: the server works out the ad account's total daily
// budget once the change is made (active campaigns and their active ad sets, read live from
// Meta) and asks decide() (meta-ads-policy.ts):
//   blocked → refused (above a cap, or "suggest only"); the cap holds even in autonomous mode
//   ask     → a pending action the owner approves or rejects on the Anúncios page; on approval
//             the caps are checked again with fresh numbers before anything is sent
//   run     → done now (autonomous mode, inside the caps)
// Every step lands in meta_ads_actions with the state before and after.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { fail, object, type Actor, type Res } from "./coordinator-agents"
import { AdsError, type AdsClient, type MetaAdSet, type MetaCampaign } from "./meta-ads"
import { decide, getPolicy, logAction } from "./meta-ads-policy"
import { adGate } from "./switches"

type Deps = { db: Db; encKey: string; ads: AdsClient }
export type TargetType = "campaign" | "adset" | "ad"
export type Change = { op: "status"; status: "ACTIVE" | "PAUSED" } | { op: "budget"; dailyBudget: number }
type Planned = { targetType: TargetType; targetId: string; change: Change }

const META_ID = /^\d{1,30}$/
const cents = (v?: string) => (v ? Number(v) / 100 : 0)
const round = (n: number) => Math.round(n * 100) / 100

/**
 * Daily budget that can be spent across the ad account: an active campaign with its own budget
 * counts that; without one, the active ad sets under it count theirs. Status here is what the
 * owner set (status), not what Meta shows after review (effective_status).
 */
export function dailyTotal(campaigns: MetaCampaign[], adsets: MetaAdSet[]): number {
  let total = 0
  for (const c of campaigns) {
    if (c.status !== "ACTIVE") continue
    if (c.daily_budget) total += cents(c.daily_budget)
    else for (const s of adsets) if (s.campaign_id === c.id && s.status === "ACTIVE") total += cents(s.daily_budget)
  }
  return round(total)
}

async function tokenFor(deps: Deps, userId: string, adAccountId: string): Promise<{ token: string; currency: string | null } | Res> {
  const [acc] = await deps.db.query<{ currency: string | null }>(`select currency from meta_ad_accounts where id = $1 and user_id = $2`, [adAccountId, userId])
  if (!acc) return fail(404, "not_found", "ad account not found")
  const [c] = await deps.db.query<{ access_token_enc: Uint8Array; scopes: string[] }>(`select access_token_enc, scopes from meta_ads_connections where user_id = $1`, [userId])
  if (!c) return fail(409, "not_connected", "Meta Ads is not connected (the owner connects it in Anúncios)")
  if (!c.scopes?.includes("ads_management")) return fail(409, "meta_write_permission", "the Meta login has no ads_management: the owner connects again with a configuration that includes it")
  return { token: decrypt(c.access_token_enc, deps.encKey), currency: acc.currency }
}

type Snapshot = { campaigns: MetaCampaign[]; adsets: MetaAdSet[] }
type Before = { status: string | null; dailyBudget: number | null; spendsWhenOn: boolean }

/** The target as it is now, and the account's daily total before and after the change. */
async function measure(deps: Deps, token: string, adAccountId: string, p: Planned): Promise<{ before: Before; totalBefore: number; totalAfter: number } | null> {
  const [campaigns, adsets] = await Promise.all([deps.ads.campaigns(token, adAccountId), deps.ads.adsets(token, adAccountId)])
  const snap: Snapshot = { campaigns: campaigns.map((c) => ({ ...c })), adsets: adsets.map((s) => ({ ...s })) }
  const totalBefore = dailyTotal(snap.campaigns, snap.adsets)
  let before: Before
  if (p.targetType === "campaign") {
    const c = snap.campaigns.find((x) => x.id === p.targetId)
    if (!c) return null
    before = { status: c.status ?? null, dailyBudget: c.daily_budget ? cents(c.daily_budget) : null, spendsWhenOn: true }
    if (p.change.op === "status") c.status = p.change.status
    else c.daily_budget = String(Math.round(p.change.dailyBudget * 100))
  } else if (p.targetType === "adset") {
    const s = snap.adsets.find((x) => x.id === p.targetId)
    if (!s) return null
    before = { status: s.status ?? null, dailyBudget: s.daily_budget ? cents(s.daily_budget) : null, spendsWhenOn: true }
    if (p.change.op === "status") s.status = p.change.status
    else s.daily_budget = String(Math.round(p.change.dailyBudget * 100))
  } else {
    // an ad has no budget of its own: turning it on spends what its ad set already allows
    const ads = await deps.ads.ads(token, adAccountId)
    const a = ads.find((x) => x.id === p.targetId)
    if (!a) return null
    before = { status: a.status ?? null, dailyBudget: null, spendsWhenOn: true }
  }
  return { before, totalBefore, totalAfter: dailyTotal(snap.campaigns, snap.adsets) }
}

/** Whether the change can cost more than today: turning on, or raising a budget. */
const spends = (p: Planned, before: Before) =>
  p.change.op === "status" ? p.change.status === "ACTIVE" && before.status !== "ACTIVE" : p.change.dailyBudget > (before.dailyBudget ?? 0)

const params = (c: Change): Record<string, string> => (c.op === "status" ? { status: c.status } : { daily_budget: String(Math.round(c.dailyBudget * 100)) })

function metaFail(e: unknown): Res {
  const message = e instanceof Error ? e.message.replace(/access_token=[^&\s]+/gi, "access_token=***") : String(e)
  if (e instanceof AdsError) {
    if (e.kind === "login") return fail(409, "meta_login_expired", "the Meta Ads login expired; the owner connects again in Anúncios")
    if (e.kind === "permission") return fail(409, "meta_write_permission", message.slice(0, 200))
    return fail(502, "meta_error", message.slice(0, 300))
  }
  throw e
}

/**
 * The Coordinator asks for a change. POST /ads/{campaigns|adsets|ads}/{id}/status
 * { adAccountId, status: ACTIVE|PAUSED, reason? } and POST /ads/{campaigns|adsets}/{id}/budget
 * { adAccountId, dailyBudget, reason? }.
 */
export async function requestChangeApi(deps: Deps, actor: Actor, targetType: TargetType, targetId: string, op: "status" | "budget", raw: unknown): Promise<Res> {
  const body = object(raw) ?? {}
  const adAccountId = typeof body.adAccountId === "string" ? body.adAccountId : ""
  if (!/^act_\d+$/.test(adAccountId)) return fail(422, "validation", "adAccountId is required, like act_123")
  if (!META_ID.test(targetId)) return fail(422, "validation", "the id is a Meta numeric id")
  let change: Change
  if (op === "status") {
    if (body.status !== "ACTIVE" && body.status !== "PAUSED") return fail(422, "validation", "status is ACTIVE or PAUSED")
    change = { op, status: body.status }
  } else {
    if (targetType === "ad") return fail(422, "validation", "an ad has no budget: change its ad set or campaign")
    const v = body.dailyBudget
    if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return fail(422, "validation", "dailyBudget is a positive number in the ad account's currency")
    change = { op, dailyBudget: round(v) }
  }
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : undefined
  const ctx = await tokenFor(deps, actor.userId, adAccountId)
  if ("status" in ctx) return ctx
  const plan: Planned = { targetType, targetId, change }
  const kind = op === "status" ? (change.op === "status" && change.status === "ACTIVE" ? "activate" : "pause") : "budget"
  const off = await adGate(deps.db, actor.userId, adAccountId, false)
  if (off) return fail(403, off.code, off.message)
  const policy = await getPolicy(deps.db, actor.userId, adAccountId)
  const base = { userId: actor.userId, adAccountId, kind, targetType, targetId, requestedBy: "coordinator" as const, keyName: actor.keyName, reason, payload: plan }

  let m: Awaited<ReturnType<typeof measure>>
  try {
    m = await measure(deps, ctx.token, adAccountId, plan)
  } catch (e) {
    return metaFail(e)
  }
  if (!m) return fail(404, "not_found", `${targetType} not found in this ad account`)
  const willSpend = spends(plan, m.before)
  if (willSpend) {
    const g = await adGate(deps.db, actor.userId, adAccountId, true)
    if (g) {
      await logAction(deps.db, { ...base, status: "blocked", before: m.before, error: g.code })
      return fail(422, g.code, g.message)
    }
  }
  const d = decide(policy, { spends: willSpend, dailyBudgetAfter: willSpend ? m.totalAfter : undefined })
  const numbers = { dailyTotalBefore: m.totalBefore, dailyTotalAfter: m.totalAfter, dailyCap: policy.dailyCap, monthlyCap: policy.monthlyCap }
  if (d.verdict === "blocked") {
    await logAction(deps.db, { ...base, status: "blocked", before: m.before, error: d.reason, payload: { ...plan, ...numbers } })
    if (d.reason === "suggest_only") return fail(403, "autonomy_suggest", "the owner set this ad account to 'only reads and suggests'")
    return fail(422, "cap_exceeded", `the ad account's daily budget would be ${m.totalAfter} ${ctx.currency ?? ""}, above the owner's ${d.reason === "daily_cap" ? "daily" : "monthly"} cap`.replace(/\s+/g, " "))
  }
  if (d.verdict === "ask") {
    const actionId = await logAction(deps.db, { ...base, status: "pending", before: m.before, payload: { ...plan, ...numbers } })
    return { status: 202, body: { ok: true, pending: true, actionId, message: "waiting for the owner's approval on the Anúncios page", ...numbers } }
  }
  try {
    await deps.ads.update(ctx.token, targetId, params(change))
  } catch (e) {
    await logAction(deps.db, { ...base, status: "failed", before: m.before, error: e instanceof Error ? e.message : String(e) })
    return metaFail(e)
  }
  const actionId = await logAction(deps.db, { ...base, status: "done", before: m.before, after: change, payload: { ...plan, ...numbers } })
  return { status: 200, body: { ok: true, done: true, actionId, ...numbers } }
}

/**
 * The owner approves or rejects a pending change (Anúncios page). Approval checks the caps again
 * with fresh numbers from Meta; above a cap it is blocked, not sent.
 */
export async function decideAction(deps: Deps, userId: string, actionId: string, approve: boolean): Promise<{ ok: boolean; status: string; error?: string }> {
  if (!/^[0-9a-f-]{36}$/i.test(actionId)) return { ok: false, status: "not_found" }
  // claim it once: two clicks never send twice
  const [a] = await deps.db.query<{ ad_account_id: string; target_type: TargetType; target_id: string; payload: Planned }>(
    `update meta_ads_actions set status = $3, decided_at = now() where id = $1 and user_id = $2 and status = 'pending'
     returning ad_account_id, target_type, target_id, payload`,
    [actionId, userId, approve ? "approved" : "rejected"],
  )
  if (!a) return { ok: false, status: "not_found" }
  if (!approve) return { ok: true, status: "rejected" }
  const finish = (status: "done" | "failed" | "blocked", extra: { after?: unknown; error?: string } = {}) =>
    deps.db.query(`update meta_ads_actions set status = $2, after = $3, error = $4 where id = $1`, [actionId, status, extra.after === undefined ? null : JSON.stringify(extra.after), extra.error ?? null])
  const ctx = await tokenFor(deps, userId, a.ad_account_id)
  if ("status" in ctx) {
    await finish("failed", { error: "not connected or no ads_management" })
    return { ok: false, status: "failed", error: "not_connected" }
  }
  const plan: Planned = { targetType: a.target_type, targetId: a.target_id, change: a.payload.change }
  try {
    const m = await measure(deps, ctx.token, a.ad_account_id, plan)
    if (!m) {
      await finish("failed", { error: "not found in this ad account" })
      return { ok: false, status: "failed", error: "not_found" }
    }
    const policy = await getPolicy(deps.db, userId, a.ad_account_id)
    const willSpend = spends(plan, m.before)
    // the owner said yes, but a switch turned off since then still stops it
    const g = await adGate(deps.db, userId, a.ad_account_id, willSpend)
    if (g) {
      await finish("blocked", { error: g.code })
      return { ok: false, status: "blocked", error: g.code }
    }
    // the owner said yes: only the caps can still stop it
    const d = decide({ ...policy, autonomy: "auto" }, { spends: willSpend, dailyBudgetAfter: willSpend ? m.totalAfter : undefined })
    if (d.verdict === "blocked") {
      await finish("blocked", { error: d.reason })
      return { ok: false, status: "blocked", error: d.reason }
    }
    await deps.ads.update(ctx.token, plan.targetId, params(plan.change))
    await finish("done", { after: plan.change })
    return { ok: true, status: "done" }
  } catch (e) {
    const message = e instanceof Error ? e.message.replace(/access_token=[^&\s]+/gi, "access_token=***") : String(e)
    await finish("failed", { error: message.slice(0, 500) })
    return { ok: false, status: "failed", error: message.slice(0, 200) }
  }
}
