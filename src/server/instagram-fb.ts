// Client for an Instagram account connected through the unified login (Facebook Login
// for Business). Apps created recently only have this one. The token is the token of the
// Facebook Page linked to the Instagram account: it does not expire, and it talks to
// graph.facebook.com, where "me" is the Page.

import { IgError, igMediaInsights, type IgMediaItem, type InstagramClient } from "./instagram"

export type LinkedInstagram = {
  pageId: string
  pageToken: string
  igUserId: string
  username: string
  pictureUrl?: string
}

/** Page tokens do not expire: a far date keeps the token renewal away from them. */
export const IGFB_TOKEN_SECONDS = 10 * 365 * 86400

export const IGFB_SCOPES = [
  "instagram_basic",
  "instagram_manage_messages",
  "instagram_manage_comments",
  "instagram_manage_insights", // views and reach of each post
  "pages_read_engagement",
  "pages_show_list",
  "pages_manage_metadata",
]

/**
 * Fields subscribed on the Instagram account itself ({ig-id}/subscribed_apps). Comments
 * need to be here too: without them Meta only sends messages, even if the app's
 * dashboard lists "comments".
 */
export const IGFB_WEBHOOK_FIELDS = ["comments", "messages", "messaging_postbacks"]

export function httpInstagramFb(apiVersion: string, fetchImpl: typeof fetch = fetch): InstagramClient & {
  listLinkedInstagram(userToken: string): Promise<LinkedInstagram[]>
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
    // Sends as the Instagram account itself: it works for a Page token and for the token
    // of a business portfolio (accounts without a Page).
    sendMessage: (token, igUserId, recipient, message) => call(token, "POST", `${igUserId}/messages`, undefined, { recipient, message }),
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
    getMe: async (token) => {
      const r = await call<{ instagram_business_account?: { id: string; username?: string; profile_picture_url?: string } }>(token, "GET", "me", {
        fields: "instagram_business_account{id,username,profile_picture_url}",
      })
      const a = r.instagram_business_account
      if (!a) throw new IgError("The Page has no Instagram account linked", 400)
      return { user_id: a.id, username: a.username ?? a.id, profile_picture_url: a.profile_picture_url }
    },
    subscribe: async (token, igUserId, fields) => {
      await call(token, "POST", `${igUserId}/subscribed_apps`, { subscribed_fields: fields.join(",") })
    },
    refreshToken: async (token) => ({ access_token: token, expires_in: IGFB_TOKEN_SECONDS }),

    listLinkedInstagram: async (userToken) => {
      const r = await call<{
        data?: {
          id: string
          access_token: string
          instagram_business_account?: { id: string; username?: string; profile_picture_url?: string }
        }[]
      }>(userToken, "GET", "me/accounts", { fields: "id,access_token,instagram_business_account{id,username,profile_picture_url}", limit: "100" })
      const viaPages = (r.data ?? [])
        .filter((p) => p.instagram_business_account && p.access_token)
        .map((p) => ({
          pageId: p.id,
          pageToken: p.access_token,
          igUserId: p.instagram_business_account!.id,
          username: p.instagram_business_account!.username ?? p.instagram_business_account!.id,
          pictureUrl: p.instagram_business_account!.profile_picture_url,
        }))
      if (viaPages.length) return viaPages

      // No Page: the unified login can share an Instagram account through a business
      // portfolio. Those accounts are reached with the user token itself.
      const assigned = await call<{ data?: { id: string; username?: string; profile_picture_url?: string }[] }>(
        userToken,
        "GET",
        "me/assigned_instagram_accounts",
        { fields: "id,username,profile_picture_url", limit: "100" },
      ).catch(() => ({ data: [] as { id: string; username?: string; profile_picture_url?: string }[] }))
      return (assigned.data ?? []).map((a) => ({
        pageId: "",
        pageToken: userToken,
        igUserId: a.id,
        username: a.username ?? a.id,
        pictureUrl: a.profile_picture_url,
      }))
    },
  }
}
