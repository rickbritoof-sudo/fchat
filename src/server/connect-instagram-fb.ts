// Unified login (Facebook Login for Business) for Instagram: code → user token →
// 60-day user token → the Pages with an Instagram account linked, each with its own
// Page token that does not expire → stored encrypted → subscribed to messages.

import type { Db } from "./db"
import { encrypt } from "./crypto"
import { httpFacebook } from "./facebook"
import { hasAllFields, readSubscriptions } from "./webhook-diagnostics"
import { IGFB_SCOPES, IGFB_TOKEN_SECONDS, IGFB_WEBHOOK_FIELDS, httpInstagramFb } from "./instagram-fb"

/** A portfolio token lasts 60 days and is not renewed yet: it is marked to expire a little earlier. */
const PORTFOLIO_TOKEN_SECONDS = 55 * 86400

export type ConnectResult = { ok: true; accounts: string[]; subscribed: number } | { ok: false; error: "exchange" | "noaccount" | "subscribe" }

export async function connectInstagramUnified(opts: {
  db: Db
  userId: string
  app: { appId: string; appSecret: string }
  code: string
  redirectUri: string
  apiVersion: string
  encKey: string
  fetchImpl?: typeof fetch
  log?: (msg: string, data?: unknown) => void
}): Promise<ConnectResult> {
  const { db, app, apiVersion } = opts
  const fetchImpl = opts.fetchImpl ?? fetch
  const tokenUrl = new URL(`https://graph.facebook.com/${apiVersion}/oauth/access_token`)
  tokenUrl.searchParams.set("client_id", app.appId)
  tokenUrl.searchParams.set("client_secret", app.appSecret)
  tokenUrl.searchParams.set("redirect_uri", opts.redirectUri)
  tokenUrl.searchParams.set("code", opts.code)
  const short = (await (await fetchImpl(tokenUrl, { signal: AbortSignal.timeout(20_000) })).json().catch(() => ({}))) as { access_token?: string }
  if (!short.access_token) return { ok: false, error: "exchange" }

  // 60-day token; if Meta refuses the exchange, the short one is used as it is
  const longUser = await httpFacebook(apiVersion, fetchImpl)
    .longLivedUserToken(app.appId, app.appSecret, short.access_token)
    .catch(() => short.access_token!)
  const igfb = httpInstagramFb(apiVersion, fetchImpl)
  const linked = await igfb.listLinkedInstagram(longUser)
  if (!linked.length) return { ok: false, error: "noaccount" }

  let subscribed = 0
  for (const a of linked) {
    await db.query(
      `insert into ig_accounts (user_id, ig_user_id, username, profile_pic_url, access_token_enc, token_expires_at, scopes, status, platform)
       values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7, 'ok', 'instagram_fb')
       on conflict (ig_user_id) do update set
         username = excluded.username, profile_pic_url = excluded.profile_pic_url,
         access_token_enc = excluded.access_token_enc, token_expires_at = excluded.token_expires_at,
         scopes = excluded.scopes, status = 'ok', platform = 'instagram_fb'
       where ig_accounts.user_id = excluded.user_id and ig_accounts.platform in ('instagram', 'instagram_fb')`,
      [opts.userId, a.igUserId, a.username, a.pictureUrl ?? null, encrypt(a.pageToken, opts.encKey), a.pageId ? IGFB_TOKEN_SECONDS : PORTFOLIO_TOKEN_SECONDS, IGFB_SCOPES],
    )
    try {
      await igfb.subscribe(a.pageToken, a.igUserId, IGFB_WEBHOOK_FIELDS)
      // Meta answers success even when nothing sticks: read the subscription back
      const seen = await readSubscriptions(a.pageToken, a.igUserId, apiVersion, fetchImpl).catch(() => null)
      if (seen && !hasAllFields(seen, IGFB_WEBHOOK_FIELDS)) throw new Error(`Meta shows these subscribed fields: ${seen.fields.join(",") || "none"}`)
      await db.query(`update ig_accounts set webhooks_subscribed = true where ig_user_id = $1`, [a.igUserId])
      subscribed++
    } catch (e) {
      opts.log?.("[instagram] could not subscribe the Page to webhooks", String(e))
    }
  }
  return { ok: true, accounts: linked.map((a) => a.username), subscribed }
}
