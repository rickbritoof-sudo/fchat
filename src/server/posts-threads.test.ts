import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { IgError } from "./instagram"
import type { InstagramPublisher, ContainerStatus } from "./instagram-publish"
import { httpThreadsPublisher } from "./threads-publish"
import { setSwitch } from "./switches"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const JPG = "https://cdn.example.com/a.jpg"
const MP4 = "https://cdn.example.com/v.mp4"
const T0 = new Date("2026-12-10T12:00:00Z")

function fakeThreads() {
  const calls: string[] = []
  const state = { status: [] as ContainerStatus[], failCreate: null as Error | null, quota: { used: 0, total: 250, windowSeconds: 86400 } }
  const pub: InstagramPublisher = {
    async createContainer(_t, user, fields) {
      calls.push(`container:${user}:${JSON.stringify(fields)}`)
      if (state.failCreate) throw state.failCreate
      return { id: "c1" }
    },
    async containerStatus() {
      calls.push("status")
      return state.status.shift() ?? { status_code: "FINISHED" }
    },
    async publish(_t, user, id) {
      calls.push(`publish:${user}:${id}`)
      return { id: "t1" }
    },
    async permalink(_t, id) {
      return `https://www.threads.com/@rick/post/${id}`
    },
    async comment(_t, id, text) {
      calls.push(`reply:${id}:${text}`)
      return { id: "r1" }
    },
    async quota() {
      return state.quota
    },
  }
  return { pub, calls, state }
}

describe("posts panel, Threads (text, image, video)", () => {
  let db: Db
  let userId: string
  let th: string
  let thNoPerm: string
  let ig: string
  let deps: CoordinatorDeps
  let f: ReturnType<typeof fakeThreads>
  let igCalls: string[]
  const actor = { userId: "", keyId: null, keyName: "panel" }

  const account = async (id: string, platform: string, scopes: string[]) =>
    (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, scopes) values ($1, $2, $3, $4, now() + interval '60 days', $5, $6) returning id`, [userId, id, `n-${id}`, encrypt("th-token", KEY), platform, scopes]))[0].id

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    f = fakeThreads()
    igCalls = []
    const igPub = new Proxy({}, { get: (_t, k) => async () => void igCalls.push(String(k)) }) as unknown as InstagramPublisher
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), publisherFor: () => igPub, threadsPublisher: f.pub, publishWait: { waitMs: 0, pollMs: 0, sleep: async () => {} }, now: () => T0 }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    actor.userId = userId
    th = await account("th-1", "threads", ["threads_basic", "threads_content_publish"])
    thNoPerm = await account("th-2", "threads", ["threads_basic"])
    ig = await account("ig-1", "instagram_fb", [])
    for (const a of [th, thNoPerm, ig]) {
      await setSwitch(db, actor, a, "posts", true)
      await setSwitch(db, actor, a, "publishing", true)
    }
  })

  const call = (method: string, path: string, body?: unknown) => handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: `Bearer ${SECRET}` })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const approved = async (body: Record<string, unknown>, acc = th) => {
    const r = await call("POST", `/accounts/${acc}/posts`, body)
    expect(r.status).toBe(200)
    const id = b(r).post.id as string
    await call("POST", `/accounts/${acc}/posts/${id}/approve`, { confirmedByOwner: true })
    return id
  }
  const publish = (id: string, acc = th) => call("POST", `/accounts/${acc}/posts/${id}/publish`, {})
  const row = async (id: string) => (await db.query<any>(`select * from social_posts where id = $1`, [id]))[0] // eslint-disable-line @typescript-eslint/no-explicit-any

  it("the account list says it is Threads", async () => {
    const r = await call("GET", "/accounts")
    expect(JSON.stringify(b(r))).toContain('"platform":"threads"')
  })

  it("drafts are checked by account kind: text and image only, 500 characters, jpg or png", async () => {
    expect((await call("POST", `/accounts/${th}/posts`, { type: "reel", mediaUrls: [MP4] })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "video", mediaUrls: [MP4] })).status).toBe(200)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "video", mediaUrls: ["https://cdn.example.com/v.avi"] })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "video", mediaUrls: [JPG] })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "carousel", mediaUrls: [JPG, JPG] })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "text" })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "text", caption: "x".repeat(501) })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "text", caption: "x".repeat(500) })).status).toBe(200)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "image", mediaUrls: ["https://cdn.example.com/a.gif"] })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/posts`, { type: "image", mediaUrls: [JPG], caption: "Foto" })).status).toBe(200)
  })

  it("text post: container, status, publish, link saved, first comment as a reply", async () => {
    const id = await approved({ type: "text", caption: "Olá!", hashtags: "#sares", firstComment: "Veja o link" })
    const r = await publish(id)
    expect(r.status).toBe(200)
    expect(b(r).post).toMatchObject({ status: "published", mediaId: "t1", permalink: "https://www.threads.com/@rick/post/t1" })
    expect(f.calls).toEqual(['container:th-1:{"media_type":"TEXT","text":"Olá!\\n\\n#sares"}', "status", "publish:th-1:c1", "reply:t1:Veja o link"])
    expect(igCalls).toEqual([])
  })

  it("image post sends image_url and waits for the container", async () => {
    f.state.status = [{ status_code: "IN_PROGRESS" }, { status_code: "FINISHED" }]
    const id = await approved({ type: "image", mediaUrls: [JPG], caption: "Foto" })
    // the test's wait is 0: still processing -> 202 and nothing published
    const first = await publish(id)
    expect(first.status).toBe(202)
    expect(f.calls.some((c) => c.startsWith("publish:"))).toBe(false)
    // the next call continues from the same container and publishes
    const r = await publish(id)
    expect(r.status).toBe(200)
    expect(f.calls.filter((c) => c.startsWith("container:"))).toEqual([`container:th-1:{"media_type":"IMAGE","image_url":"${JPG}","text":"Foto"}`])
    expect(f.calls).toContain("publish:th-1:c1")
  })

  it("video post: container with video_url, waits for Meta to process it, publishes only when FINISHED", async () => {
    f.state.status = [{ status_code: "IN_PROGRESS" }]
    const id = await approved({ type: "video", mediaUrls: [MP4], caption: "Vídeo", firstComment: "Link aqui" })
    const first = await publish(id)
    expect(first.status).toBe(202) // still processing: nothing published, container kept
    expect(f.calls.some((c) => c.startsWith("publish:"))).toBe(false)
    expect((await row(id)).status).toBe("approved")
    const r = await publish(id)
    expect(r.status).toBe(200)
    expect(f.calls.filter((c) => c.startsWith("container:"))).toEqual([`container:th-1:{"media_type":"VIDEO","video_url":"${MP4}","text":"Vídeo"}`])
    expect(f.calls.slice(-2)).toEqual(["publish:th-1:c1", "reply:t1:Link aqui"])
    expect(await row(id)).toMatchObject({ status: "published", media_id: "t1", container_id: null })
  })

  it("a video Meta cannot process fails the post, keeps the draft, and nothing is published", async () => {
    f.state.status = [{ status_code: "ERROR", status: "unsupported codec" }]
    const id = await approved({ type: "video", mediaUrls: [MP4] })
    const r = await publish(id)
    expect(r.status).toBe(502)
    expect(f.calls.some((c) => c.startsWith("publish:"))).toBe(false)
    expect(await row(id)).toMatchObject({ status: "failed" })
    expect((await row(id)).error).toContain("unsupported codec")
  })

  it("video switch off or no permission: nothing is sent", async () => {
    const id = await approved({ type: "video", mediaUrls: [MP4] })
    await setSwitch(db, actor, th, "publishing", false)
    expect(b(await publish(id)).error.code).toBe("publishing_disabled")
    const id2 = await approved({ type: "video", mediaUrls: [MP4] }, thNoPerm)
    expect(b(await publish(id2, thNoPerm)).error.code).toBe("missing_permission")
    expect(f.calls).toEqual([])
  })

  it("nothing publishes without the owner's approval", async () => {
    const r = await call("POST", `/accounts/${th}/posts`, { type: "text", caption: "Oi" })
    const res = await publish(b(r).post.id)
    expect(res.status).toBe(422)
    expect(b(res).error.code).toBe("not_approved")
    expect(f.calls).toEqual([])
  })

  it("switch off: 422 publishing_disabled and nothing is sent", async () => {
    const id = await approved({ type: "text", caption: "Oi" })
    await setSwitch(db, actor, th, "publishing", false)
    const r = await publish(id)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("publishing_disabled")
    expect(f.calls).toEqual([])
    await setSwitch(db, actor, th, "publishing", true)
    await setSwitch(db, actor, th, "posts", false)
    expect(b(await publish(id)).error.code).toBe("posts_disabled")
    expect(f.calls).toEqual([])
  })

  it("a profile without threads_content_publish shows it and sends nothing", async () => {
    const id = await approved({ type: "text", caption: "Oi" }, thNoPerm)
    const r = await publish(id, thNoPerm)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("missing_permission")
    expect(f.calls).toEqual([])
  })

  it("a Meta failure keeps the draft as failed, with the reason", async () => {
    f.state.failCreate = new IgError("Invalid text", 400, 100)
    const id = await approved({ type: "text", caption: "Oi" })
    const r = await publish(id)
    expect(r.status).toBe(502)
    expect(await row(id)).toMatchObject({ status: "failed", error: "Invalid text" })
  })

  it("an expired Threads login says so", async () => {
    f.state.failCreate = new IgError("token", 400, 190)
    const id = await approved({ type: "text", caption: "Oi" })
    const r = await publish(id)
    expect(b(r).error.code).toBe("meta_login_expired")
    expect(b(r).error.message).toContain("Threads login")
  })

  it("the publishing limit stops before sending and keeps the post", async () => {
    f.state.quota = { used: 250, total: 250, windowSeconds: 86400 }
    const id = await approved({ type: "text", caption: "Oi" })
    const r = await publish(id)
    expect(r.status).toBe(429)
    expect(f.calls).toEqual([])
    expect((await row(id)).status).toBe("approved")
  })

  it("an account never publishes another account's post", async () => {
    const id = await approved({ type: "text", caption: "Oi" })
    const r = await publish(id, thNoPerm)
    expect(r.status).toBe(404)
    expect(f.calls).toEqual([])
  })

  it("scheduling an unapproved Threads post is refused (full scheduling tests live in posts-threads-schedule.test.ts)", async () => {
    const created = await call("POST", `/accounts/${th}/posts`, { type: "text", caption: "Oi" })
    const r = await call("POST", `/accounts/${th}/posts/${b(created).post.id}/schedule`, { scheduledAt: "2026-12-11T12:00:00Z", confirmedByOwner: true })
    expect(r.status).toBe(422)
    expect(f.calls).toEqual([])
  })
})

describe("Threads HTTP publisher", () => {
  it("calls the documented endpoints with the token in the header, not in the URL", async () => {
    const seen: { url: URL; method: string; auth: string | null }[] = []
    const impl = (async (input: URL | string, init?: RequestInit) => {
      const url = new URL(String(input))
      seen.push({ url, method: init?.method ?? "GET", auth: new Headers(init?.headers).get("Authorization") })
      const json = (b: unknown) => new Response(JSON.stringify(b))
      if (url.pathname.endsWith("/threads_publishing_limit")) return json({ data: [{ quota_usage: 3, config: { quota_total: 250, quota_duration: 86400 } }] })
      if (url.pathname.endsWith("/c1")) return json({ status: "ERROR", error_message: "bad image" })
      return json({ id: "c1" })
    }) as unknown as typeof fetch
    const p = httpThreadsPublisher(impl)
    await p.createContainer("TOK", "42", { media_type: "TEXT", text: "oi" })
    expect(await p.containerStatus("TOK", "c1")).toEqual({ status_code: "ERROR", status: "bad image" })
    await p.publish("TOK", "42", "c1")
    expect(await p.quota("TOK", "42")).toEqual({ used: 3, total: 250, windowSeconds: 86400 })
    expect(seen.map((s) => `${s.method} ${s.url.pathname}`)).toEqual(["POST /v1.0/42/threads", "GET /v1.0/c1", "POST /v1.0/42/threads_publish", "GET /v1.0/42/threads_publishing_limit"])
    expect(seen.every((s) => s.auth === "Bearer TOK" && !s.url.search.includes("TOK"))).toBe(true)
  })
})
