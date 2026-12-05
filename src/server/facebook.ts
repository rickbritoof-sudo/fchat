// Client for a Facebook Page: Messenger and Page comments, through the Graph API.
// It has the same shape as the Instagram client, so the engine runs the same
// automations on both. The token is a Page access token, which does not expire
// when it comes from a long-lived user token.
//
// Two differences from Instagram the engine has to live with:
// - Meta does not say whether a person likes or follows a Page, so getProfile
//   answers is_user_follow_business = true and the "do you follow?" step lets them through.
// - A commenter's id is not their Messenger id. The private reply goes to the
//   comment_id; the Messenger id arrives with the first tap or message.

import { IgError, type IgMediaItem, type InstagramClient, type PostMetrics } from "./instagram"

export type FbPage = { id: string; name: string; access_token: string; picture?: { data?: { url?: string } } }

export const FB_SCOPES = [
  "pages_show_list",
  "pages_manage_metadata",
  "pages_read_engagement",
  "pages_manage_engagement",
  "pages_messaging",
  "pages_manage_posts", // publish posts, photos, videos and Reels on the Page
  "read_insights", // views and reach of each Page post
]

export const FB_WEBHOOK_FIELDS = ["feed", "messages", "messaging_postbacks", "message_echoes"]

/** Page tokens do not expire: a far date keeps the token renewal away from them. */
export const FB_TOKEN_SECONDS = 10 * 365 * 86400

export function httpFacebook(apiVersion: string, fetchImpl: typeof fetch = fetch): InstagramClient & {
  listPages(userToken: string): Promise<FbPage[]>
  longLivedUserToken(appId: string, appSecret: string, shortToken: string): Promise<string>
  /** The permissions the person really granted (they can untick some), not the ones we asked for. */
  grantedPermissions(userToken: string): Promise<string[]>
} {
  const base = `https://graph.facebook.com/${apiVersion}`

  async function call<T>(token: string, method: "GET" | "POST", path: string, params?: Record<string, string>, body?: unknown): Promise<T> {
    const url = new URL(`${base}/${path}`)
    for (const [k, v] of Object.entries(params ?? {})) url.searchParams.set(k, v)
    url.searchParams.set("access_token", token)
    const res = await fetchImpl(url, {
      method,
      headers: body ? { "Content-Type": "application/json" } : undefined,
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
    // Messenger Send API. A private reply uses recipient { comment_id }.
    sendMessage: (token, pageId, recipient, message) =>
      call(token, "POST", `${pageId}/messages`, undefined, { recipient, message, messaging_type: "RESPONSE" }),
    replyToComment: (token, commentId, text) => call(token, "POST", `${commentId}/comments`, undefined, { message: text }),
    // Like a comment as the Page: POST /{comment-id}/likes (pages_manage_engagement).
    likeComment: async (token, commentId) => {
      await call(token, "POST", `${commentId}/likes`)
    },
    getProfile: async (token, psid) => {
      const p = await call<{ first_name?: string; last_name?: string; name?: string }>(token, "GET", psid, {
        fields: "first_name,last_name",
      }).catch(() => ({}) as { first_name?: string; last_name?: string; name?: string })
      const name = [p.first_name, p.last_name].filter(Boolean).join(" ") || p.name
      return { name, is_user_follow_business: true }
    },
    getProfilePic: async (token, psid) => (await call<{ profile_pic?: string }>(token, "GET", psid, { fields: "profile_pic" })).profile_pic ?? null,
    getMedia: async (token, postId) => {
      const r = await call<{ id: string; created_time: string; message?: string }>(token, "GET", postId, { fields: "id,created_time,message" })
      return { id: r.id, timestamp: r.created_time, caption: r.message }
    },
    listMedia: async (token, pageId, after) => {
      const r = await call<{
        data: {
          id: string
          message?: string
          full_picture?: string
          permalink_url?: string
          created_time: string
          reactions?: { summary?: { total_count?: number } }
          comments?: { summary?: { total_count?: number } }
          shares?: { count?: number }
        }[]
        paging?: { cursors?: { after?: string }; next?: string }
      }>(token, "GET", `${pageId}/posts`, {
        fields: "id,message,full_picture,permalink_url,created_time,reactions.summary(total_count).limit(0),comments.summary(true).limit(0),shares",
        limit: "24",
        ...(after ? { after } : {}),
      })
      const data: IgMediaItem[] = (r.data ?? []).map((p) => ({
        id: p.id,
        caption: p.message,
        media_type: "IMAGE",
        media_product_type: "FEED",
        media_url: p.full_picture,
        permalink: p.permalink_url,
        timestamp: p.created_time,
        like_count: p.reactions?.summary?.total_count,
        comments_count: p.comments?.summary?.total_count,
        shares_count: p.shares?.count ?? 0,
      }))
      return { data, after: r.paging?.next ? r.paging.cursors?.after : undefined }
    },
    // Page post insights (needs read_insights): post_media_view = views, post_total_media_view_unique = reach.
    mediaInsights: async (token, item): Promise<PostMetrics> => {
      const r = await call<{ data?: { name: string; values?: { value?: number }[] }[] }>(token, "GET", `${item.id}/insights`, {
        metric: "post_media_view,post_total_media_view_unique",
      })
      const v = (name: string) => {
        const n = r.data?.find((x) => x.name === name)?.values?.[0]?.value
        return typeof n === "number" ? n : null
      }
      return {
        views: v("post_media_view"),
        reach: v("post_total_media_view_unique"),
        likes: item.like_count ?? null,
        comments: item.comments_count ?? null,
        shares: item.shares_count ?? null,
        saves: null,
        avgWatchSeconds: null,
      }
    },
    getMe: async (token) => {
      const r = await call<{ id: string; name: string; picture?: { data?: { url?: string } } }>(token, "GET", "me", {
        fields: "id,name,picture",
      })
      return { user_id: r.id, username: r.name, profile_picture_url: r.picture?.data?.url }
    },
    subscribe: async (token, pageId, fields) => {
      await call(token, "POST", `${pageId}/subscribed_apps`, { subscribed_fields: fields.join(",") })
    },
    // Page tokens do not expire: nothing to renew.
    refreshToken: async (token) => ({ access_token: token, expires_in: FB_TOKEN_SECONDS }),

    listPages: async (userToken) => {
      const r = await call<{ data?: FbPage[] }>(userToken, "GET", "me/accounts", { fields: "id,name,access_token,picture", limit: "100" })
      return r.data ?? []
    },
    grantedPermissions: async (userToken) => {
      const r = await call<{ data?: { permission: string; status: string }[] }>(userToken, "GET", "me/permissions")
      return (r.data ?? []).filter((p) => p.status === "granted").map((p) => p.permission)
    },
    longLivedUserToken: async (appId, appSecret, shortToken) => {
      const url = new URL(`${base}/oauth/access_token`)
      url.searchParams.set("grant_type", "fb_exchange_token")
      url.searchParams.set("client_id", appId)
      url.searchParams.set("client_secret", appSecret)
      url.searchParams.set("fb_exchange_token", shortToken)
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(20_000) })
      const json = (await res.json().catch(() => ({}))) as { access_token?: string; error?: { message?: string; code?: number } }
      if (!res.ok || !json.access_token) throw new IgError(json.error?.message ?? "exchange failed", res.status, json.error?.code, json)
      return json.access_token
    },
  }
}

export type Platform = "instagram" | "facebook"
