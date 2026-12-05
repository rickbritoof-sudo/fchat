// Connects a Threads profile: code → short token → 60-day token → /me → stored encrypted
// as an account of its own (platform 'threads'). Nothing here logs or returns a token.

import type { Db } from "./db"
import { encrypt } from "./crypto"
import { THREADS_SCOPES, THREADS_TOKEN_SECONDS, type ThreadsClient } from "./threads"

/** Which step failed, so the owner knows what to fix: the code (app ID/secret, redirect URL), the 60-day token or reading the profile. */
export type ConnectStep = "code" | "long_token" | "profile"
export type ConnectThreadsResult = { ok: true; username: string } | { ok: false; error: "exchange" | "profile" | "taken"; step?: ConnectStep; detail?: string }

/** What Meta said, without any token or secret, short enough for the screen. */
export function safeDetail(e: unknown, secrets: string[] = []): string {
  let m = e instanceof Error ? e.message : String(e)
  for (const x of secrets) if (x.length > 3) m = m.split(x).join("***")
  m = m.replace(/access_token=[^&\s]+/gi, "access_token=***").replace(/(client_secret|code)=[^&\s]+/gi, "$1=***").replace(/Bearer\s+\S+/gi, "Bearer ***").replace(/\b(TH|IG|EA)[A-Za-z0-9_-]{30,}/g, "***")
  const code = e && typeof e === "object" && "code" in e && typeof (e as { code?: unknown }).code === "number" ? ` (código ${(e as { code: number }).code})` : ""
  return (m.replace(/\s+/g, " ").trim().slice(0, 200) + code).trim()
}

export async function connectThreads(a: {
  db: Db
  userId: string
  client: Pick<ThreadsClient, "exchangeCode" | "longLivedToken" | "getMe">
  appId: string
  appSecret: string
  code: string
  redirectUri: string
  encKey: string
  log?: (m: string, d?: unknown) => void
}): Promise<ConnectThreadsResult> {
  let token: string
  let expiresIn = THREADS_TOKEN_SECONDS
  let step: ConnectStep = "code"
  const hide = [a.appSecret, a.code]
  try {
    const short = await a.client.exchangeCode(a.appId, a.appSecret, a.redirectUri, a.code)
    step = "long_token"
    hide.push(short.access_token)
    const long = await a.client.longLivedToken(a.appSecret, short.access_token)
    token = long.access_token
    expiresIn = long.expires_in ?? THREADS_TOKEN_SECONDS
  } catch (e) {
    const detail = safeDetail(e, hide)
    a.log?.("[threads] token exchange failed", { step, redirectUri: a.redirectUri, detail })
    return { ok: false, error: "exchange", step, detail }
  }
  let me: Awaited<ReturnType<ThreadsClient["getMe"]>>
  try {
    me = await a.client.getMe(token)
  } catch (e) {
    const detail = safeDetail(e, [a.appSecret, token])
    a.log?.("[threads] could not read the profile", { detail })
    return { ok: false, error: "profile", step: "profile", detail }
  }
  const rows = await a.db.query<{ id: string }>(
    `insert into ig_accounts (user_id, ig_user_id, username, profile_pic_url, access_token_enc, token_expires_at, scopes, status, platform, webhooks_subscribed)
     values ($1, $2, $3, $4, $5, now() + make_interval(secs => $6), $7, 'ok', 'threads', false)
     on conflict (ig_user_id) do update set
       username = excluded.username, profile_pic_url = excluded.profile_pic_url,
       access_token_enc = excluded.access_token_enc, token_expires_at = excluded.token_expires_at,
       scopes = excluded.scopes, status = 'ok'
     where ig_accounts.user_id = excluded.user_id and ig_accounts.platform = 'threads'
     returning id`,
    [a.userId, me.id, me.username, me.threads_profile_picture_url ?? null, encrypt(token, a.encKey), expiresIn, THREADS_SCOPES],
  )
  // another user (or another kind of account) already holds this id: nothing was written
  if (!rows.length) return { ok: false, error: "taken" }
  return { ok: true, username: me.username }
}
