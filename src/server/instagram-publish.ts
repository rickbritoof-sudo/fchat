// Instagram content publishing (Graph API), two steps: create a media container, then
// publish it. Works for both kinds of Instagram account Plugchat connects:
// "instagram_fb" (Facebook login, graph.facebook.com) and "instagram" (Instagram login,
// graph.instagram.com). The Facebook Page kind has its own flow (facebook-publish.ts).

import { env } from "./env"
import { IgError } from "./instagram"

export type ContainerStatus = { status_code: "IN_PROGRESS" | "FINISHED" | "ERROR" | "EXPIRED" | "PUBLISHED" | string; status?: string }

export interface InstagramPublisher {
  /** POST /{ig-user-id}/media with the given fields (image_url, video_url, media_type, caption, children...). */
  createContainer(token: string, igUserId: string, fields: Record<string, string>): Promise<{ id: string }>
  containerStatus(token: string, containerId: string): Promise<ContainerStatus>
  /** POST /{ig-user-id}/media_publish */
  publish(token: string, igUserId: string, creationId: string): Promise<{ id: string }>
  permalink(token: string, mediaId: string): Promise<string | null>
  comment(token: string, mediaId: string, text: string): Promise<{ id: string }>
  /** Posts used in the rolling window and the total allowed; null when Meta does not say. */
  quota(token: string, igUserId: string): Promise<{ used: number; total: number; windowSeconds: number } | null>
}

/** Meta's "slow down" family: app, user and page rate limits, and the publishing limit. */
export const RATE_LIMIT_CODES = [4, 9, 17, 32, 613]

export function httpPublisher(platform: string, apiVersion: string, fetchImpl: typeof fetch = fetch): InstagramPublisher {
  const viaInstagram = platform !== "instagram_fb"
  const base = `${viaInstagram ? "https://graph.instagram.com" : "https://graph.facebook.com"}/${apiVersion}`

  async function call<T>(token: string, method: "GET" | "POST", path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${base}/${path}`)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    if (!viaInstagram) url.searchParams.set("access_token", token)
    const res = await fetchImpl(url, { method, headers: viaInstagram ? { Authorization: `Bearer ${token}` } : undefined, signal: AbortSignal.timeout(25_000) })
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number; error_user_msg?: string } }
    if (!res.ok || json.error) {
      throw new IgError(json.error?.error_user_msg ?? json.error?.message ?? `HTTP ${res.status}`, res.status, json.error?.code, json)
    }
    return json as T
  }

  return {
    createContainer: (token, igUserId, fields) => call(token, "POST", `${igUserId}/media`, fields),
    containerStatus: (token, id) => call(token, "GET", id, { fields: "status_code,status" }),
    publish: (token, igUserId, creationId) => call(token, "POST", `${igUserId}/media_publish`, { creation_id: creationId }),
    permalink: async (token, mediaId) => (await call<{ permalink?: string }>(token, "GET", mediaId, { fields: "permalink" })).permalink ?? null,
    comment: (token, mediaId, text) => call(token, "POST", `${mediaId}/comments`, { message: text }),
    quota: async (token, igUserId) => {
      const r = await call<{ data?: { quota_usage?: number; config?: { quota_total?: number; quota_duration?: number } }[] }>(token, "GET", `${igUserId}/content_publishing_limit`, {
        fields: "quota_usage,config",
      })
      const d = r.data?.[0]
      return d?.config?.quota_total != null && d.quota_usage != null ? { used: d.quota_usage, total: d.config.quota_total, windowSeconds: d.config.quota_duration ?? 86400 } : null
    },
  }
}

export const publisherFor = (platform: string): InstagramPublisher => httpPublisher(platform, env.apiVersion())

/** Account kinds that publish posts: Instagram here, Facebook Pages in facebook-publish.ts. */
export const publishesVia = (platform: string): boolean => platform === "instagram" || platform === "instagram_fb" || platform === "facebook"
