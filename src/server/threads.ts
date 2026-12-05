// Threads API client (graph.threads.net). Threads has its own login and its own app
// ID and secret (Meta app > Use cases > Threads API > Settings), not the Facebook or
// Instagram ones. The token is a 60-day user token, renewed before it expires.
//
// Limits Meta documents for the Threads API (kept here for the publishing phases):
//   text up to 500 characters; 250 posts per 24 h per profile; images up to 8 MB (JPEG/PNG);
//   videos up to 5 minutes and 1 GB (MOV/MP4); up to 20 items in a carousel.

export const THREADS_SCOPES = ["threads_basic", "threads_content_publish"]
/** Scopes without which publishing cannot work. */
export const THREADS_PUBLISH_SCOPE = "threads_content_publish"
export const THREADS_TOKEN_SECONDS = 60 * 86400
export const THREADS_LIMITS = { textChars: 500, postsPer24h: 250, imageBytes: 8 * 1024 * 1024, videoSeconds: 300, videoBytes: 1024 * 1024 * 1024, carouselItems: 20 }

const AUTH = "https://threads.net/oauth/authorize"
const API = "https://graph.threads.net"

export class ThreadsError extends Error {
  constructor(message: string, readonly status?: number, readonly code?: number) {
    super(message)
  }
}

export function threadsAuthorizeUrl(appId: string, redirectUri: string, state: string): string {
  const url = new URL(AUTH)
  url.searchParams.set("client_id", appId)
  url.searchParams.set("redirect_uri", redirectUri)
  url.searchParams.set("scope", THREADS_SCOPES.join(","))
  url.searchParams.set("response_type", "code")
  url.searchParams.set("state", state)
  return url.toString()
}

export type ThreadsClient = ReturnType<typeof httpThreads>

export function httpThreads(fetchImpl: typeof fetch = fetch) {
  async function call<T>(url: URL, init?: RequestInit): Promise<T> {
    const res = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(20_000) })
    const json = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } | string; error_message?: string }
    const err = json.error
    if (!res.ok || err) {
      const msg = typeof err === "string" ? (json.error_message ?? err) : (err?.message ?? json.error_message ?? `HTTP ${res.status}`)
      throw new ThreadsError(msg, res.status, typeof err === "object" ? err?.code : undefined)
    }
    return json
  }
  return {
    /** code → short-lived token and the Threads user id. */
    exchangeCode: (appId: string, appSecret: string, redirectUri: string, code: string) =>
      call<{ access_token: string; user_id: number | string }>(new URL(`${API}/oauth/access_token`), {
        method: "POST",
        body: new URLSearchParams({ client_id: appId, client_secret: appSecret, grant_type: "authorization_code", redirect_uri: redirectUri, code }),
      }),
    /** short-lived → 60-day token. */
    longLivedToken: (appSecret: string, shortToken: string) => {
      const url = new URL(`${API}/access_token`)
      url.searchParams.set("grant_type", "th_exchange_token")
      url.searchParams.set("client_secret", appSecret)
      url.searchParams.set("access_token", shortToken)
      return call<{ access_token: string; expires_in?: number }>(url)
    },
    /** Renews a still-valid long-lived token for another 60 days. */
    refreshToken: (token: string) => {
      const url = new URL(`${API}/refresh_access_token`)
      url.searchParams.set("grant_type", "th_refresh_token")
      url.searchParams.set("access_token", token)
      return call<{ access_token: string; expires_in?: number }>(url).then((r) => ({ access_token: r.access_token, expires_in: r.expires_in ?? THREADS_TOKEN_SECONDS }))
    },
    getMe: (token: string) => {
      const url = new URL(`${API}/v1.0/me`)
      url.searchParams.set("fields", "id,username,threads_profile_picture_url")
      url.searchParams.set("access_token", token)
      return call<{ id: string; username: string; threads_profile_picture_url?: string }>(url)
    },
  }
}

/** What is still missing on a connected Threads account, with no token value in it. */
export type ThreadsGap = "publish_permission" | "token_expired"

export function threadsGaps(a: { scopes: string[] | null; status: string }): ThreadsGap[] {
  const gaps: ThreadsGap[] = []
  if (a.status !== "ok") gaps.push("token_expired")
  if (!a.scopes?.includes(THREADS_PUBLISH_SCOPE)) gaps.push("publish_permission")
  return gaps
}
