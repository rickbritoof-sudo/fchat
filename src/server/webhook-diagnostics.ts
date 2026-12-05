// What the owner (or the outside assistant) needs to tell "Meta did not send" from
// "Plugchat dropped it": recent deliveries, how they were handled, and, when asked,
// a live check of each account's token and webhook subscription at Meta.
// Nothing here returns a token, a secret or message text.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { igApp } from "./config"
import { env } from "./env"

type Fetch = typeof fetch

export type AccountCheck = {
  id: string
  username: string
  platform: string
  ig_user_id: string
  status: string
  webhooks_subscribed: boolean
  token_expires_at: Date | null
  live?: {
    token_app_id?: string
    token_app_matches?: boolean
    token_valid?: boolean
    token_scopes?: string[]
    subscribed_fields?: string[]
    subscribed_app_ids?: string[]
    subscribed_apps?: { id: string; name?: string; fields: string[] }[]
    notes?: string[]
    subscription_has_current_app?: boolean
    errors: string[]
  }
}

/** Reads the subscriptions of an account at Meta (graph.facebook.com accounts). */
export async function readSubscriptions(
  token: string,
  igUserId: string,
  apiVersion: string,
  fetchImpl: Fetch = fetch,
): Promise<{ appIds: string[]; fields: string[]; apps: { id: string; name?: string; fields: string[] }[] }> {
  const url = new URL(`https://graph.facebook.com/${apiVersion}/${igUserId}/subscribed_apps`)
  url.searchParams.set("access_token", token)
  const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) })
  const json = (await res.json().catch(() => ({}))) as {
    data?: { id?: string; name?: string; subscribed_fields?: string[] }[]
    error?: { message?: string }
  }
  if (!res.ok || json.error) throw new Error(json.error?.message ?? `HTTP ${res.status}`)
  const data = json.data ?? []
  return {
    appIds: data.map((d) => String(d.id ?? "")).filter(Boolean),
    fields: [...new Set(data.flatMap((d) => d.subscribed_fields ?? []))],
    apps: data.map((d) => ({ id: String(d.id ?? ""), name: d.name, fields: d.subscribed_fields ?? [] })),
  }
}

/** True when every requested field shows up in what Meta says is subscribed. */
export const hasAllFields = (seen: { fields: string[] }, wanted: string[]) => wanted.every((f) => seen.fields.includes(f))

async function liveCheck(
  a: { platform: string; ig_user_id: string; token: string },
  app: { appId: string; appSecret: string } | null,
  fetchImpl: Fetch,
): Promise<NonNullable<AccountCheck["live"]>> {
  const out: NonNullable<AccountCheck["live"]> = { errors: [] }
  if (a.platform === "whatsapp") {
    out.errors.push("WhatsApp number: no live check, see the WhatsApp card")
    return out
  }
  if (a.platform !== "instagram_fb") {
    out.errors.push("account uses the old Instagram login: live check not available")
    return out
  }
  if (app) {
    try {
      const url = new URL(`https://graph.facebook.com/${env.apiVersion()}/debug_token`)
      url.searchParams.set("input_token", a.token)
      url.searchParams.set("access_token", `${app.appId}|${app.appSecret}`)
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(15_000) })
      const j = (await res.json().catch(() => ({}))) as {
        data?: { app_id?: string; is_valid?: boolean; scopes?: string[] }
        error?: { message?: string }
      }
      if (j.error || !j.data) out.errors.push(`debug_token: ${j.error?.message ?? "no data"}`)
      else {
        out.token_app_id = j.data.app_id
        out.token_app_matches = j.data.app_id === app.appId
        out.token_valid = j.data.is_valid
        out.token_scopes = j.data.scopes
      }
    } catch (e) {
      out.errors.push(`debug_token: ${String(e)}`)
    }
  } else out.errors.push("no app saved in step 3")
  try {
    const s = await readSubscriptions(a.token, a.ig_user_id, env.apiVersion(), fetchImpl)
    out.subscribed_fields = s.fields
    out.subscribed_app_ids = s.appIds
    out.subscribed_apps = s.apps
    // This endpoint answers for the app the token belongs to and does not always return the
    // app id. An empty id is not a mismatch: with the token's app already checked above,
    // fields listed here are this app's subscription.
    if (app) {
      if (s.appIds.length) out.subscription_has_current_app = s.appIds.includes(app.appId)
      else {
        out.subscription_has_current_app = s.fields.length > 0 && out.token_app_matches === true
        if (out.subscription_has_current_app)
          out.notes = ["Meta did not return an app id for the subscription; it is read with this app's token, so it belongs to this app"]
      }
    }
  } catch (e) {
    out.errors.push(`subscribed_apps: ${String(e)}`)
  }
  return out
}

export async function webhookDiagnostics(
  db: Db,
  userId: string,
  opts: { live?: boolean; encKey: string; fetchImpl?: Fetch },
) {
  const [log, events, counts, accounts] = await Promise.all([
    db.query(`select received_at, signature, object, items, inserted, note from webhook_log order by id desc limit 40`),
    db.query(
      `select received_at, field, ig_user_id, status, error, processed_at from webhook_events order by received_at desc limit 30`,
    ),
    db.query<{ signature: string; n: number; last: Date }>(
      `select signature, count(*)::int n, max(received_at) last from webhook_log
       where received_at > now() - interval '24 hours' group by signature`,
    ),
    db.query<AccountCheck & { access_token_enc: Uint8Array }>(
      `select id, username, platform, ig_user_id, status, webhooks_subscribed, token_expires_at, access_token_enc
       from ig_accounts where user_id = $1 and status <> 'disconnected' order by created_at`,
      [userId],
    ),
  ])
  let app: { appId: string; appSecret: string } | null = null
  try {
    app = await igApp()
  } catch {
    app = null
  }
  const checked: AccountCheck[] = []
  for (const { access_token_enc, ...a } of accounts) {
    const row: AccountCheck = { ...a }
    if (opts.live) {
      row.live = await liveCheck({ platform: a.platform, ig_user_id: a.ig_user_id, token: decrypt(access_token_enc, opts.encKey) }, app, opts.fetchImpl ?? fetch)
    }
    checked.push(row)
  }
  return {
    current_app_id: app?.appId ?? null,
    login_config_set: !!(app as { configId?: string } | null)?.configId,
    deliveries_last_24h: counts,
    recent_deliveries: log,
    recent_events: events,
    accounts: checked,
    hint: opts.live ? undefined : "add ?live=1 to check each account's token and subscription at Meta",
  }
}
