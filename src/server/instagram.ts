// Client for the Instagram API with Instagram Login.
// The engine receives an InstagramClient: tests use a fake one.

export type IgMessage =
  | { text: string; quick_replies?: { content_type: "text"; title: string; payload: string }[] }
  | {
      attachment: {
        type: "template"
        payload: {
          template_type: "button"
          text: string
          buttons: ({ type: "postback"; title: string; payload: string } | { type: "web_url"; title: string; url: string })[]
        }
      }
    }

export type IgRecipient = { id: string } | { comment_id: string }

export type IgMediaItem = {
  id: string
  caption?: string
  media_type?: "IMAGE" | "VIDEO" | "CAROUSEL_ALBUM"
  media_product_type?: "FEED" | "REELS" | "STORY" | "AD"
  media_url?: string
  thumbnail_url?: string
  permalink?: string
  timestamp: string
  /** Counts Meta puts on the media itself (they need no insights permission). */
  like_count?: number
  comments_count?: number
  shares_count?: number
}

/** What Meta says about one post. null = Meta has no such number for this kind of post. */
export type PostMetrics = {
  views: number | null
  reach: number | null
  likes: number | null
  comments: number | null
  shares: number | null
  saves: number | null
  /** Reels only: average watch time in seconds. */
  avgWatchSeconds: number | null
}

export type IgProfile ={ username?: string; name?: string; is_user_follow_business?: boolean }

export class IgError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
    readonly body?: unknown,
  ) {
    super(message)
  }
  /** 190 = expired or revoked token */
  get tokenInvalid() {
    return this.code === 190
  }
}

export interface InstagramClient {
  sendMessage(token: string, igUserId: string, recipient: IgRecipient, message: IgMessage): Promise<{ message_id: string }>
  replyToComment(token: string, commentId: string, text: string): Promise<{ id: string }>
  /** Likes a public comment as the account. Only Facebook Pages offer it; the others leave it out. */
  likeComment?(token: string, commentId: string): Promise<void>
  getProfile(token: string, igsid: string): Promise<IgProfile>
  /** The contact's profile photo link (it expires after a few days). Optional: not every channel has one. */
  getProfilePic?(token: string, id: string): Promise<string | null>
  getMedia(token: string, mediaId: string): Promise<{ id: string; timestamp: string; caption?: string }>
  /** Views, reach and the rest of a post from Meta's insights. Optional: not every channel has it. */
  mediaInsights?(token: string, item: IgMediaItem): Promise<PostMetrics>
  listMedia(token: string, igUserId: string, after?: string): Promise<{ data: IgMediaItem[]; after?: string }>
  getMe(token: string): Promise<{ user_id: string; username: string; profile_picture_url?: string }>
  subscribe(token: string, igUserId: string, fields: string[]): Promise<void>
  refreshToken(token: string): Promise<{ access_token: string; expires_in: number }>
}

type InsightsCall = <T>(token: string, method: "GET" | "POST", path: string, params?: Record<string, string>) => Promise<T>

type InsightsBody = { data?: { name: string; values?: { value?: number }[]; total_value?: { value?: number } }[] }

/** Insights of one Instagram post or Reel (same call on both Instagram APIs). Metrics that Meta
 *  drops for a given kind of post would fail the whole call, so a 400 retries with the safe three. */
export async function igMediaInsights(call: InsightsCall, token: string, item: IgMediaItem): Promise<PostMetrics> {
  const reel = item.media_product_type === "REELS"
  const full = ["reach", "views", "saved", "shares", ...(reel ? ["ig_reels_avg_watch_time"] : [])].join(",")
  let r: InsightsBody
  try {
    r = await call<InsightsBody>(token, "GET", `${item.id}/insights`, { metric: full })
  } catch (e) {
    if (!(e instanceof IgError) || e.code !== 100) throw e
    r = await call<InsightsBody>(token, "GET", `${item.id}/insights`, { metric: "reach,saved,shares" })
  }
  const v = (name: string) => {
    const m = r.data?.find((x) => x.name === name)
    const n = m?.total_value?.value ?? m?.values?.[0]?.value
    return typeof n === "number" ? n : null
  }
  const watch = v("ig_reels_avg_watch_time")
  return {
    views: v("views"),
    reach: v("reach"),
    likes: item.like_count ?? null,
    comments: item.comments_count ?? null,
    shares: v("shares"),
    saves: v("saved"),
    avgWatchSeconds: watch === null ? null : Math.round(watch / 100) / 10, // Meta reports milliseconds
  }
}

export function httpInstagram(apiVersion: string, fetchImpl: typeof fetch = fetch): InstagramClient {
  const base = `https://graph.instagram.com/${apiVersion}`

  async function call<T>(token: string, method: "GET" | "POST", path: string, params?: Record<string, string>, body?: unknown): Promise<T> {
    const url = new URL(`${base}/${path}`)
    for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v)
    const res = await fetchImpl(url, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    })
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number } }
    if (!res.ok || json.error) {
      throw new IgError(json.error?.message ?? `HTTP ${res.status}`, res.status, json.error?.code, json)
    }
    return json as T
  }

  return {
    sendMessage: (token, igUserId, recipient, message) =>
      call(token, "POST", `${igUserId}/messages`, undefined, { recipient, message }),
    replyToComment: (token, commentId, text) => call(token, "POST", `${commentId}/replies`, { message: text }),
    getProfile: (token, igsid) => call(token, "GET", igsid, { fields: "username,name,is_user_follow_business" }),
    getProfilePic: async (token, igsid) => (await call<{ profile_pic?: string }>(token, "GET", igsid, { fields: "profile_pic" })).profile_pic ?? null,
    getMedia: (token, mediaId) => call(token, "GET", mediaId, { fields: "id,timestamp,caption" }),
    listMedia: async (token, igUserId, after) => {
      const r = await call<{ data: IgMediaItem[]; paging?: { cursors?: { after?: string }; next?: string } }>(token, "GET", `${igUserId}/media`, {
        fields: "id,caption,media_type,media_product_type,media_url,thumbnail_url,permalink,timestamp,like_count,comments_count",
        limit: "24",
        ...(after ? { after } : {}),
      })
      return { data: r.data ?? [], after: r.paging?.next ? r.paging.cursors?.after : undefined }
    },
    mediaInsights: (token, item) => igMediaInsights(call, token, item),
    getMe: (token) => call(token, "GET", "me", { fields: "user_id,username,profile_picture_url" }),
    subscribe: async (token, igUserId, fields) => {
      await call(token, "POST", `${igUserId}/subscribed_apps`, { subscribed_fields: fields.join(",") })
    },
    refreshToken: async (token) => {
      const url = new URL("https://graph.instagram.com/refresh_access_token")
      url.searchParams.set("grant_type", "ig_refresh_token")
      url.searchParams.set("access_token", token)
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) })
      const json = (await res.json()) as { access_token?: string; expires_in?: number; error?: { message?: string; code?: number } }
      if (!res.ok || !json.access_token) throw new IgError(json.error?.message ?? "refresh failed", res.status, json.error?.code, json)
      return { access_token: json.access_token, expires_in: json.expires_in ?? 60 * 86400 }
    },
  }
}
