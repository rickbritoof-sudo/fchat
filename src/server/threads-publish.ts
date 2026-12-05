// Publishing on Threads (graph.threads.net), same two steps as Instagram: create a media
// container, wait until Meta finished it, publish it. The client has the InstagramPublisher
// shape so the publish flow in posts-publish.ts is the same for both.
//   container  POST /{threads-user-id}/threads  media_type=TEXT|IMAGE|VIDEO, text, image_url, reply_to_id
//   status     GET  /{container-id}?fields=status,error_message   IN_PROGRESS | FINISHED | ERROR | EXPIRED | PUBLISHED
//   publish    POST /{threads-user-id}/threads_publish  creation_id
//   link       GET  /{media-id}?fields=permalink
//   limit      GET  /{threads-user-id}/threads_publishing_limit?fields=quota_usage,config
// The first comment of a post is published as a reply to it (reply_to_id).
// The token goes in the Authorization header, never in a URL.

import { IgError } from "./instagram"
import { THREADS_LIMITS, THREADS_PUBLISH_SCOPE } from "./threads"
import type { InstagramPublisher } from "./instagram-publish"

/** A Threads profile can publish only when the owner granted threads_content_publish (what Meta said, not what we asked for). */
export const canPublishToThreads = (scopes: string[] | null | undefined) => (scopes ?? []).includes(THREADS_PUBLISH_SCOPE)

export const THREADS_IMAGE_EXT = ["jpg", "jpeg", "png"]
export const THREADS_VIDEO_EXT = ["mp4", "mov"]
export const THREADS_TYPES = ["text", "image", "video"] as const

export function httpThreadsPublisher(fetchImpl: typeof fetch = fetch): InstagramPublisher {
  const base = "https://graph.threads.net/v1.0"

  async function call<T>(token: string, method: "GET" | "POST", path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${base}/${path}`)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    const res = await fetchImpl(url, { method, headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(25_000) })
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number; error_user_msg?: string } }
    if (!res.ok || json.error) throw new IgError(json.error?.error_user_msg ?? json.error?.message ?? `HTTP ${res.status}`, res.status, json.error?.code, json)
    return json as T
  }

  return {
    createContainer: (token, userId, fields) => call(token, "POST", `${userId}/threads`, fields),
    containerStatus: async (token, id) => {
      const r = await call<{ status?: string; error_message?: string }>(token, "GET", id, { fields: "status,error_message" })
      return { status_code: r.status ?? "IN_PROGRESS", status: r.error_message }
    },
    publish: (token, userId, creationId) => call(token, "POST", `${userId}/threads_publish`, { creation_id: creationId }),
    permalink: async (token, mediaId) => (await call<{ permalink?: string }>(token, "GET", mediaId, { fields: "permalink" })).permalink ?? null,
    // a reply to the post: its own container, then publish
    comment: async (token, mediaId, text) => {
      const userId = "me"
      const c = await call<{ id: string }>(token, "POST", `${userId}/threads`, { media_type: "TEXT", text, reply_to_id: mediaId })
      return call(token, "POST", `${userId}/threads_publish`, { creation_id: c.id })
    },
    quota: async (token, userId) => {
      const r = await call<{ data?: { quota_usage?: number; config?: { quota_total?: number; quota_duration?: number } }[] }>(token, "GET", `${userId}/threads_publishing_limit`, { fields: "quota_usage,config" })
      const d = r.data?.[0]
      return d?.config?.quota_total != null && d.quota_usage != null
        ? { used: d.quota_usage, total: d.config.quota_total, windowSeconds: d.config.quota_duration ?? 86400 }
        : { used: 0, total: THREADS_LIMITS.postsPer24h, windowSeconds: 86400 }
    },
  }
}

export const threadsPublisher = (): InstagramPublisher => httpThreadsPublisher()
