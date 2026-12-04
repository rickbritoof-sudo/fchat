// Meta Ads, step 2: how far the Coordinator may go in each ad account, and the spend caps.
// Only the owner sets these, on the Anúncios page; the Coordinator reads them. Later steps
// (create, publish, adjust) ask `decide()` on the server before any call to Meta, so a cap or
// an autonomy level holds whatever the Coordinator asks. Every change lands in meta_ads_actions.

import type { Db } from "./db"

export const AUTONOMY = ["suggest", "approve", "auto"] as const
export type Autonomy = (typeof AUTONOMY)[number]

/** Until the owner sets them: ask before anything that costs money, and small caps. */
export const DEFAULT_POLICY = { autonomy: "approve" as Autonomy, dailyCap: 30, monthlyCap: 1000 }
const MAX_CAP = 10_000_000

export type AdsPolicy = { adAccountId: string; autonomy: Autonomy; dailyCap: number; monthlyCap: number; isDefault: boolean; updatedAt: string | null }

export async function getPolicy(db: Db, userId: string, adAccountId: string): Promise<AdsPolicy> {
  const [p] = await db.query<{ autonomy: Autonomy; daily_cap: string; monthly_cap: string; updated_at: Date }>(
    `select autonomy, daily_cap, monthly_cap, updated_at from meta_ads_policies where user_id = $1 and ad_account_id = $2`,
    [userId, adAccountId],
  )
  if (!p) return { adAccountId, ...DEFAULT_POLICY, isDefault: true, updatedAt: null }
  return { adAccountId, autonomy: p.autonomy, dailyCap: Number(p.daily_cap), monthlyCap: Number(p.monthly_cap), isDefault: false, updatedAt: new Date(p.updated_at).toISOString() }
}

export type PolicyInput = { autonomy: string; dailyCap: number; monthlyCap: number }
export type PolicyError = "not_found" | "autonomy" | "caps"

/** Owner only (the page). Writes the old and new values to the log. */
export async function setPolicy(db: Db, userId: string, adAccountId: string, input: PolicyInput): Promise<{ ok: true; policy: AdsPolicy } | { ok: false; error: PolicyError }> {
  const [acc] = await db.query(`select 1 from meta_ad_accounts where id = $1 and user_id = $2`, [adAccountId, userId])
  if (!acc) return { ok: false, error: "not_found" }
  if (!(AUTONOMY as readonly string[]).includes(input.autonomy)) return { ok: false, error: "autonomy" }
  const daily = Math.round(input.dailyCap * 100) / 100
  const monthly = Math.round(input.monthlyCap * 100) / 100
  if (!(daily > 0) || !(monthly >= daily) || monthly > MAX_CAP) return { ok: false, error: "caps" }
  const before = await getPolicy(db, userId, adAccountId)
  await db.query(
    `insert into meta_ads_policies (user_id, ad_account_id, autonomy, daily_cap, monthly_cap) values ($1, $2, $3, $4, $5)
     on conflict (user_id, ad_account_id) do update set autonomy = excluded.autonomy, daily_cap = excluded.daily_cap,
       monthly_cap = excluded.monthly_cap, updated_at = now()`,
    [userId, adAccountId, input.autonomy, daily, monthly],
  )
  const after = await getPolicy(db, userId, adAccountId)
  const pick = (p: AdsPolicy) => ({ autonomy: p.autonomy, dailyCap: p.dailyCap, monthlyCap: p.monthlyCap })
  await logAction(db, { userId, adAccountId, kind: "policy", requestedBy: "owner", status: "done", before: before.isDefault ? null : pick(before), after: pick(after) })
  return { ok: true, policy: after }
}

export type ActionRow = {
  id: string
  kind: string
  targetType: string | null
  targetId: string | null
  status: string
  requestedBy: string
  keyName: string | null
  reason: string | null
  payload: unknown
  before: unknown
  after: unknown
  error: string | null
  createdAt: string
  decidedAt: string | null
}

export async function logAction(
  db: Db,
  a: {
    userId: string
    adAccountId: string
    kind: string
    requestedBy: "owner" | "coordinator"
    status: "pending" | "approved" | "rejected" | "done" | "failed" | "blocked"
    targetType?: string
    targetId?: string
    keyName?: string
    reason?: string
    payload?: unknown
    before?: unknown
    after?: unknown
    error?: string
  },
): Promise<string> {
  const [r] = await db.query<{ id: string }>(
    `insert into meta_ads_actions (user_id, ad_account_id, kind, target_type, target_id, status, requested_by, key_name, reason, payload, before, after, error, decided_at)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, case when $6 in ('done', 'rejected', 'blocked', 'failed') then now() end)
     returning id`,
    [
      a.userId,
      a.adAccountId,
      a.kind,
      a.targetType ?? null,
      a.targetId ?? null,
      a.status,
      a.requestedBy,
      a.keyName ?? null,
      a.reason?.slice(0, 500) ?? null,
      JSON.stringify(a.payload ?? {}),
      a.before === undefined ? null : JSON.stringify(a.before),
      a.after === undefined ? null : JSON.stringify(a.after),
      a.error?.slice(0, 500) ?? null,
    ],
  )
  return r.id
}

export async function listActions(db: Db, userId: string, adAccountId: string, limit = 50): Promise<ActionRow[]> {
  const rows = await db.query<{
    id: string
    kind: string
    target_type: string | null
    target_id: string | null
    status: string
    requested_by: string
    key_name: string | null
    reason: string | null
    payload: unknown
    before: unknown
    after: unknown
    error: string | null
    created_at: Date
    decided_at: Date | null
  }>(
    `select id, kind, target_type, target_id, status, requested_by, key_name, reason, payload, before, after, error, created_at, decided_at
       from meta_ads_actions where user_id = $1 and ad_account_id = $2 order by created_at desc limit $3`,
    [userId, adAccountId, Math.min(Math.max(limit, 1), 200)],
  )
  return rows.map((r) => ({
    id: r.id,
    kind: r.kind,
    targetType: r.target_type,
    targetId: r.target_id,
    status: r.status,
    requestedBy: r.requested_by,
    keyName: r.key_name,
    reason: r.reason,
    payload: r.payload,
    before: r.before,
    after: r.after,
    error: r.error,
    createdAt: new Date(r.created_at).toISOString(),
    decidedAt: r.decided_at ? new Date(r.decided_at).toISOString() : null,
  }))
}

/**
 * What happens to a change the Coordinator asks for, by the owner's level and caps.
 * `spends` is true for anything that can cost money (turn on, publish, raise a budget);
 * `dailyBudgetAfter` is the ad account's total daily budget once the change is made.
 * Creating something paused never spends.
 */
export function decide(
  p: Pick<AdsPolicy, "autonomy" | "dailyCap" | "monthlyCap">,
  change: { spends: boolean; dailyBudgetAfter?: number; daysInMonth?: number },
): { verdict: "run" | "ask" | "blocked"; reason?: "suggest_only" | "daily_cap" | "monthly_cap" } {
  if (p.autonomy === "suggest") return { verdict: "blocked", reason: "suggest_only" }
  if (change.dailyBudgetAfter != null) {
    if (change.dailyBudgetAfter > p.dailyCap) return { verdict: "blocked", reason: "daily_cap" }
    if (change.dailyBudgetAfter * (change.daysInMonth ?? 31) > p.monthlyCap) return { verdict: "blocked", reason: "monthly_cap" }
  }
  if (!change.spends) return { verdict: "run" }
  return { verdict: p.autonomy === "auto" ? "run" : "ask" }
}

/**
 * Links an ad account to one of the owner's connected accounts (or unlinks it with null), and
 * logs who did it. The owner on the page or the Coordinator through the API (Akane allowed it,
 * 04/12); either way the connected account must be the owner's own, so accounts never mix.
 */
export async function linkAdAccountLogged(
  db: Db,
  userId: string,
  adAccountId: string,
  igAccountId: string | null,
  by: { requestedBy: "owner" | "coordinator"; keyName?: string; reason?: string },
): Promise<{ ok: true; before: string | null; after: string | null } | { ok: false; error: "not_found" | "account_not_found" }> {
  const [acc] = await db.query<{ ig_account_id: string | null }>(`select ig_account_id from meta_ad_accounts where id = $1 and user_id = $2`, [adAccountId, userId])
  if (!acc) return { ok: false, error: "not_found" }
  if (igAccountId) {
    const [own] = await db.query(`select 1 from ig_accounts where id::text = $1 and user_id = $2`, [igAccountId, userId])
    if (!own) return { ok: false, error: "account_not_found" }
  }
  await db.query(`update meta_ad_accounts set ig_account_id = $3, updated_at = now() where id = $1 and user_id = $2`, [adAccountId, userId, igAccountId])
  if (acc.ig_account_id !== igAccountId) {
    await logAction(db, {
      userId,
      adAccountId,
      kind: igAccountId ? "link" : "unlink",
      targetType: "account",
      targetId: igAccountId ?? acc.ig_account_id ?? undefined,
      requestedBy: by.requestedBy,
      status: "done",
      keyName: by.keyName,
      reason: by.reason,
      before: { accountId: acc.ig_account_id },
      after: { accountId: igAccountId },
    })
  }
  return { ok: true, before: acc.ig_account_id, after: igAccountId }
}
