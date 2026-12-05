import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { IgError } from "./instagram"
import type { FacebookPublisher, ReelStatus } from "./facebook-publish"
import type { InstagramPublisher } from "./instagram-publish"
import { setSwitch } from "./switches"
import { runScheduledPosts } from "./posts-schedule"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const JPG = "https://cdn.example.com/a.jpg"
const PNG = "https://cdn.example.com/a.png"
const MP4 = "https://cdn.example.com/v.mp4"
const T0 = new Date("2026-12-10T12:00:00Z")

function fakePage() {
  const calls: string[] = []
  const state = { reel: [] as ReelStatus[], failText: null as Error | null }
  const fb: FacebookPublisher = {
    async publishText(_t, page, message) {
      calls.push(`text:${page}:${message}`)
      if (state.failText) throw state.failText
      return { id: `${page}_1` }
    },
    async publishPhoto(_t, page, url, caption) {
      calls.push(`photo:${url}:${caption}`)
      return { id: "ph1", postId: `${page}_2` }
    },
    async publishVideo(_t, _p, url, description) {
      calls.push(`video:${url}:${description}`)
      return { id: "vid1" }
    },
    async reelStart() {
      calls.push("reel:start")
      return { videoId: "reel1" }
    },
    async reelUpload(_t, id, url) {
      calls.push(`reel:upload:${id}:${url}`)
    },
    async reelFinish(_t, _p, id) {
      calls.push(`reel:finish:${id}`)
    },
    async reelStatus() {
      calls.push("reel:status")
      return { status: state.reel.shift() ?? "ready" }
    },
    async permalink(_t, id) {
      return `https://facebook.com/${id}`
    },
    async comment(_t, id, text) {
      calls.push(`comment:${id}:${text}`)
      return { id: "c" }
    },
  }
  return { fb, calls, state }
}

describe("posts panel, phase 5 (Facebook Pages)", () => {
  let db: Db
  let userId: string
  let page: string
  let ig: string
  let deps: CoordinatorDeps
  let f: ReturnType<typeof fakePage>
  let igCalls: string[]
  const actor = { userId: "", keyId: null, keyName: "panel" }

  const account = async (id: string, platform: string, scopes: string[]) =>
    (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, scopes) values ($1, $2, $3, $4, now() + interval '60 days', $5, $6) returning id`, [userId, id, `n-${id}`, encrypt("page-token", KEY), platform, scopes]))[0].id

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    f = fakePage()
    igCalls = []
    const igPub = new Proxy({}, { get: (_t, k) => async () => void igCalls.push(String(k)) }) as unknown as InstagramPublisher
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), publisherFor: () => igPub, facebookPublisher: f.fb, publishWait: { waitMs: 0, pollMs: 0, sleep: async () => {} }, now: () => T0 }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    actor.userId = userId
    page = await account("page-1", "facebook", ["pages_show_list", "pages_manage_posts", "pages_read_engagement"])
    ig = await account("ig-1", "instagram_fb", [])
    for (const a of [page, ig]) {
      await setSwitch(db, actor, a, "posts", true)
      await setSwitch(db, actor, a, "publishing", true)
    }
  })

  const call = (method: string, path: string, body?: unknown) => handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: `Bearer ${SECRET}` })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const approved = async (body: Record<string, unknown>, acc = page) => {
    const r = await call("POST", `/accounts/${acc}/posts`, body)
    expect(r.status).toBe(200)
    const id = b(r).post.id as string
    await call("POST", `/accounts/${acc}/posts/${id}/approve`, { confirmedByOwner: true })
    return id
  }
  const publish = (id: string, acc = page) => call("POST", `/accounts/${acc}/posts/${id}/publish`, {})
  const row = async (id: string) => (await db.query<any>(`select * from social_posts where id = $1`, [id]))[0] // eslint-disable-line @typescript-eslint/no-explicit-any

  it("drafts are checked by account kind: text only on Pages, carousel only on Instagram", async () => {
    expect((await call("POST", `/accounts/${page}/posts`, { type: "carousel", mediaUrls: [JPG, JPG] })).status).toBe(422)
    expect((await call("POST", `/accounts/${page}/posts`, { type: "text" })).status).toBe(422) // needs text
    expect((await call("POST", `/accounts/${page}/posts`, { type: "text", caption: "Oi", mediaUrls: [JPG] })).status).toBe(422)
    expect((await call("POST", `/accounts/${ig}/posts`, { type: "text", caption: "Oi" })).status).toBe(422)
    expect((await call("POST", `/accounts/${page}/posts`, { type: "image", mediaUrls: [PNG] })).status).toBe(200) // a Page takes png
    expect((await call("POST", `/accounts/${ig}/posts`, { type: "image", mediaUrls: [PNG] })).status).toBe(422) // Instagram does not
  })

  it("text post: POST /feed, id and permalink saved, first comment after", async () => {
    const id = await approved({ type: "text", caption: "Olá!", hashtags: "#sares", firstComment: "Veja o link" })
    const r = await publish(id)
    expect(r.status).toBe(200)
    expect(b(r).post).toMatchObject({ status: "published", mediaId: "page-1_1", permalink: "https://facebook.com/page-1_1" })
    expect(f.calls).toEqual(["text:page-1:Olá!\n\n#sares", "comment:page-1_1:Veja o link"])
    expect(igCalls).toEqual([]) // nothing went through the Instagram flow
  })

  it("image uses /photos, video uses /videos", async () => {
    const img = await approved({ type: "image", mediaUrls: [JPG], caption: "Foto" })
    expect((await publish(img)).status).toBe(200)
    expect(await row(img)).toMatchObject({ media_id: "page-1_2", status: "published" })
    const vid = await approved({ type: "video", mediaUrls: [MP4], caption: "Vídeo" })
    expect((await publish(vid)).status).toBe(200)
    expect(await row(vid)).toMatchObject({ media_id: "vid1" })
    expect(f.calls).toEqual([`photo:${JPG}:Foto`, `video:${MP4}:Vídeo`])
  })

  it("Reel: start, upload, finish, then waits for ready", async () => {
    f.state.reel = ["processing", "ready"]
    deps.publishWait = { waitMs: 60_000, pollMs: 0, sleep: async () => {} }
    const id = await approved({ type: "reel", mediaUrls: [MP4], caption: "Reel" })
    const r = await publish(id)
    expect(r.status).toBe(200)
    expect(f.calls).toEqual(["reel:start", `reel:upload:reel1:${MP4}`, "reel:finish:reel1", "reel:status", "reel:status"])
    expect(await row(id)).toMatchObject({ status: "published", media_id: "reel1", container_id: null })
  })

  it("Reel still processing: 202, nothing reported as published, the next call does not redo the phases", async () => {
    f.state.reel = ["processing"]
    const id = await approved({ type: "reel", mediaUrls: [MP4] })
    const r = await publish(id)
    expect(r.status).toBe(202)
    expect(await row(id)).toMatchObject({ status: "approved", container_id: "fb:reel1:done" })
    f.calls.length = 0
    expect((await publish(id)).status).toBe(200)
    expect(f.calls).toEqual(["reel:status"]) // no second start, upload or finish
  })

  it("a Page without pages_manage_posts shows as such: 422 missing_permission, nothing sent, cannot schedule", async () => {
    const weak = await account("page-2", "facebook", ["pages_show_list", "pages_read_engagement"])
    await setSwitch(db, actor, weak, "posts", true)
    await setSwitch(db, actor, weak, "publishing", true)
    const id = await approved({ type: "text", caption: "Oi" }, weak)
    const r = await publish(id, weak)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("missing_permission")
    const s = await call("POST", `/accounts/${weak}/posts/${id}/schedule`, { scheduledAt: "2026-12-11T10:00" })
    expect(b(s).error.code).toBe("missing_permission")
    expect(f.calls).toEqual([])
    expect((await row(id)).status).toBe("approved")
  })

  it("switches still apply to a Page: publishing off sends nothing", async () => {
    const id = await approved({ type: "text", caption: "Oi" })
    await setSwitch(db, actor, page, "publishing", false)
    expect(b(await publish(id)).error.code).toBe("publishing_disabled")
    expect(f.calls).toEqual([])
  })

  it("30 API posts in 24 hours is the Page limit: 429 before sending", async () => {
    for (let i = 0; i < 30; i++) await db.query(`insert into social_posts (user_id, ig_account_id, type, caption, status, published_at, approved_at) values ($1, $2, 'text', 'x', 'published', now(), now())`, [userId, page])
    const id = await approved({ type: "text", caption: "Oi" })
    const r = await publish(id)
    expect(r.status).toBe(429)
    expect(r.headers?.["Retry-After"]).toBeTruthy()
    expect(f.calls).toEqual([])
  })

  it("Meta rejects: failed with the reason, content kept", async () => {
    f.state.failText = new IgError("(#200) Requires pages_manage_posts permission", 403, 200)
    const id = await approved({ type: "text", caption: "Oi" })
    const r = await publish(id)
    expect(r.status).toBe(502)
    expect(await row(id)).toMatchObject({ status: "failed", caption: "Oi" })
    expect((await row(id)).error).toContain("pages_manage_posts")
  })

  it("the worker publishes a scheduled Page post at its time", async () => {
    const id = await approved({ type: "text", caption: "Agendado" })
    const sc = await call("POST", `/accounts/${page}/posts/${id}/schedule`, { scheduledAt: "2026-12-10T10:00" }) // 13:00 UTC, after T0
    expect(sc.status).toBe(200)
    const run = (now: Date) => runScheduledPosts({ db, encKey: KEY, publisherFor: deps.publisherFor!, facebookPublisher: f.fb, waitMs: 0, pollMs: 0, sleep: async () => {}, now: () => now })
    await run(T0)
    expect(f.calls).toEqual([]) // not early
    await run(new Date("2026-12-10T13:01:00Z"))
    expect(f.calls).toEqual(["text:page-1:Agendado"])
    expect((await row(id)).status).toBe("published")
  })
})
