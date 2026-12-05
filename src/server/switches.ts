// Module switches per connected account (see db/migrations/0029). The owner decides what
// each account does:
//   automation  comment/DM automations fire (off: they still exist, they just do not fire)
//   posts       approved posts may be published or scheduled
//   ads         the Coordinator may operate this account's ads
//   like_comments  like public comments on a Facebook Page (opt-in, hourly cap)
//   publishing  master switch: nothing is published (post, Reel or ad) while it is off
// Publishing needs the master switch ON and the owner's approval of that item.
// A switch is never inferred: with no row, posts and publishing are OFF.

import type { Db } from "./db"
import { audit, type Actor } from "./coordinator-agents"

export const SWITCH_MODULES = ["automation", "posts", "ads", "publishing", "like_comments"] as const
export type SwitchModule = (typeof SWITCH_MODULES)[number]

/** What a missing row means. Automation and ads keep today's behavior; the rest is opt-in. */
export const SWITCH_DEFAULT: Record<SwitchModule, boolean> = { automation: true, ads: true, posts: false, publishing: false, like_comments: false }

export type SwitchState = { enabled: boolean; set: boolean }

export async function getSwitches(db: Db, accountId: string): Promise<Record<SwitchModule, SwitchState>> {
  const rows = await db.query<{ module: SwitchModule; enabled: boolean }>(`select module, enabled from account_switches where ig_account_id = $1`, [accountId])
  const out = {} as Record<SwitchModule, SwitchState>
  for (const m of SWITCH_MODULES) {
    const r = rows.find((x) => x.module === m)
    out[m] = { enabled: r ? r.enabled : SWITCH_DEFAULT[m], set: Boolean(r) }
  }
  return out
}

export async function isOn(db: Db, accountId: string, module: SwitchModule): Promise<boolean> {
  const [r] = await db.query<{ enabled: boolean }>(`select enabled from account_switches where ig_account_id = $1 and module = $2`, [accountId, module])
  return r ? r.enabled : SWITCH_DEFAULT[module]
}

/** Sets a switch and logs it (who, before, after). `actor.keyName` is "panel" for the owner on the page. */
export async function setSwitch(db: Db, actor: Actor, accountId: string, module: SwitchModule, enabled: boolean): Promise<{ before: boolean; after: boolean }> {
  const before = await isOn(db, accountId, module)
  await db.query(
    `insert into account_switches (ig_account_id, module, enabled) values ($1, $2, $3)
     on conflict (ig_account_id, module) do update set enabled = excluded.enabled, updated_at = now()`,
    [accountId, module, enabled],
  )
  await audit(db, actor, { action: "switch.set", targetType: "switch", targetId: `${accountId}:${module}`, before: { enabled: before }, after: { enabled }, confirmed: true })
  return { before, after: enabled }
}

export type Gate = { code: "publishing_disabled" | "posts_disabled"; message: string }

/**
 * Asked before any call to Meta that publishes. null = allowed (the item's own approval is
 * checked separately). `posts` also needs its module on; ads only need the master switch.
 */
export async function publishGate(db: Db, accountId: string, kind: "post" | "ad"): Promise<Gate | null> {
  if (!(await isOn(db, accountId, "publishing"))) {
    return { code: "publishing_disabled", message: "publishing is turned off for this account: the owner turns it on in the dashboard (nothing was sent)" }
  }
  if (kind === "post" && !(await isOn(db, accountId, "posts"))) {
    return { code: "posts_disabled", message: "the posts module is turned off for this account: the owner turns it on in the dashboard (nothing was sent)" }
  }
  return null
}

export type AdGate = { code: "ads_disabled" | "publishing_disabled"; message: string }

/**
 * The switches of the connected account an ad account is linked to. An ad account linked to
 * no account has no switches to read, so nothing stops it (link it in Anúncios to control it).
 * `publishes` = turning something on or raising spend: needs the master switch too.
 */
export async function adGate(db: Db, userId: string, adAccountId: string, publishes: boolean): Promise<AdGate | null> {
  const [a] = await db.query<{ ig_account_id: string | null }>(`select ig_account_id from meta_ad_accounts where id = $1 and user_id = $2`, [adAccountId, userId])
  if (!a?.ig_account_id) return null
  if (!(await isOn(db, a.ig_account_id, "ads"))) {
    return { code: "ads_disabled", message: "the ads module is turned off for the account this ad account is linked to: the owner turns it on in the dashboard (nothing was sent)" }
  }
  if (publishes) {
    const g = await publishGate(db, a.ig_account_id, "ad")
    if (g) return { code: "publishing_disabled", message: g.message }
  }
  return null
}
