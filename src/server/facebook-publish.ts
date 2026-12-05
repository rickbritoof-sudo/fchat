// Publishing on a Facebook Page (Graph API, Page access token). It is NOT the Instagram
// container + publish flow; each kind has its own call:
//   text   POST /{page-id}/feed       message
//   image  POST /{page-id}/photos     url, caption
//   video  POST /{page-id}/videos     file_url, description
//   Reel   POST /{page-id}/video_reels in 3 phases: start -> upload (file_url) -> finish (video_state=PUBLISHED),
//          then GET /{video-id}?fields=status until it is ready
// Permissions: pages_manage_posts and pages_read_engagement. Meta allows 30 API-published posts
// per Page in 24 hours (counted by us before sending).

import { env } from "./env"
import { IgError } from "./instagram"

export const FB_PUBLISH_SCOPES = ["pages_manage_posts", "pages_read_engagement"]
export const FB_DAILY_API_POSTS = 30

/** A Page can publish only when the owner granted both permissions (what Meta said, not what we asked for). */
export const canPublishToPage = (scopes: string[] | null | undefined) => FB_PUBLISH_SCOPES.every((s) => (scopes ?? []).includes(s))

export type ReelStatus = "ready" | "processing" | "error"

export interface FacebookPublisher {
  publishText(token: string, pageId: string, message: string): Promise<{ id: string }>
  publishPhoto(token: string, pageId: string, url: string, caption: string): Promise<{ id: string; postId: string | null }>
  publishVideo(token: string, pageId: string, fileUrl: string, description: string): Promise<{ id: string }>
  reelStart(token: string, pageId: string): Promise<{ videoId: string }>
  reelUpload(token: string, videoId: string, fileUrl: string): Promise<void>
  reelFinish(token: string, pageId: string, videoId: string, description: string): Promise<void>
  reelStatus(token: string, videoId: string): Promise<{ status: ReelStatus; detail?: string }>
  permalink(token: string, objectId: string): Promise<string | null>
  comment(token: string, objectId: string, text: string): Promise<{ id: string }>
}

export function httpFacebookPublisher(apiVersion: string, fetchImpl: typeof fetch = fetch): FacebookPublisher {
  const base = `https://graph.facebook.com/${apiVersion}`

  async function call<T>(token: string, method: "GET" | "POST", path: string, params: Record<string, string> = {}): Promise<T> {
    const url = new URL(`${base}/${path}`)
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
    url.searchParams.set("access_token", token)
    const res = await fetchImpl(url, { method, signal: AbortSignal.timeout(25_000) })
    const json = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number; error_user_msg?: string } }
    if (!res.ok || json.error) throw new IgError(json.error?.error_user_msg ?? json.error?.message ?? `HTTP ${res.status}`, res.status, json.error?.code, json)
    return json as T
  }

  return {
    publishText: (token, pageId, message) => call(token, "POST", `${pageId}/feed`, { message }),
    publishPhoto: async (token, pageId, url, caption) => {
      const r = await call<{ id: string; post_id?: string }>(token, "POST", `${pageId}/photos`, { url, ...(caption ? { caption } : {}), published: "true" })
      return { id: r.id, postId: r.post_id ?? null }
    },
    publishVideo: (token, pageId, fileUrl, description) => call(token, "POST", `${pageId}/videos`, { file_url: fileUrl, ...(description ? { description } : {}) }),
    reelStart: async (token, pageId) => {
      const r = await call<{ video_id: string }>(token, "POST", `${pageId}/video_reels`, { upload_phase: "start" })
      return { videoId: r.video_id }
    },
    reelUpload: async (token, videoId, fileUrl) => {
      // hosted file: the file is fetched by Meta from file_url (it must be a public link)
      const res = await fetchImpl(`https://rupload.facebook.com/video-upload/${apiVersion}/${videoId}`, {
        method: "POST",
        headers: { Authorization: `OAuth ${token}`, file_url: fileUrl },
        signal: AbortSignal.timeout(25_000),
      })
      const json = (await res.json().catch(() => ({}))) as { success?: boolean; debug_info?: { message?: string }; error?: { message?: string } }
      if (!res.ok || json.success === false) throw new IgError(json.error?.message ?? json.debug_info?.message ?? `upload failed (HTTP ${res.status})`, res.status)
    },
    reelFinish: async (token, pageId, videoId, description) => {
      await call(token, "POST", `${pageId}/video_reels`, { upload_phase: "finish", video_id: videoId, video_state: "PUBLISHED", ...(description ? { description } : {}) })
    },
    reelStatus: async (token, videoId) => {
      const r = await call<{ status?: { video_status?: string; processing_phase?: { errors?: { message?: string }[] } } }>(token, "GET", videoId, { fields: "status" })
      const s = r.status?.video_status ?? ""
      if (s === "ready") return { status: "ready" }
      if (["error", "upload_failed", "expired"].includes(s)) return { status: "error", detail: r.status?.processing_phase?.errors?.[0]?.message ?? s }
      return { status: "processing" }
    },
    permalink: async (token, objectId) => (await call<{ permalink_url?: string }>(token, "GET", objectId, { fields: "permalink_url" }).catch(() => ({}) as { permalink_url?: string })).permalink_url ?? null,
    comment: (token, objectId, text) => call(token, "POST", `${objectId}/comments`, { message: text }),
  }
}

export const facebookPublisher = (): FacebookPublisher => httpFacebookPublisher(env.apiVersion())
