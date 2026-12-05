// Connects a Threads profile: code → short token → 60-day token → /me → stored encrypted
// as an account of its own (platform 'threads'). Nothing here logs or returns a token.

import type { Db } from "./db"
import { encrypt } from "./crypto"
import { THREADS_SCOPES, THREADS_TOKEN_SECONDS, type ThreadsClient } from "./threads"

export type ConnectThreadsResult = { ok: true; username: string } | { ok: false; error: "exchange" | "profile" | "taken" }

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
  try {
    const short = await a.client.exchangeCode(a.appId, a.appSecret, a.redirectUri, a.code)
    const long = await a.client.longLivedToken(a.appSecret, short.access_token)
    token = long.access_token
    expiresIn = long.expires_in ?? THREADS_TOKEN_SECONDS
  } catch (e) {
    a.log?.("[threads] token exchange failed", String(e))
    return { ok: false, error: "exchange" }
  }
  let me: Awaited<ReturnType<ThreadsClient["getMe"]>>
  try {
    me = await a.client.getMe(token)
  } catch (e) {
    a.log?.("[threads] could not read the profile", String(e))
    return { ok: false, error: "profile" }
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
