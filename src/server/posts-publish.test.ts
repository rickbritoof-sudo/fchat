import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"
import { IgError } from "./instagram"
import type { InstagramPublisher } from "./instagram-publish"
import { setSwitch } from "./switches"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const JPG = "https://cdn.example.com/a.jpg"
const MP4 = "https://cdn.example.com/v.mp4"

function fakePublisher() {
  const calls: string[] = []
  const containers: Record<string, string>[] = []
  const state = { statuses: [] as string[], failCreate: null as Error | null, failPublish: null as Error | null, failComment: false, quota: null as { used: number; total: number; windowSeconds: number } | null }
  const pub: InstagramPublisher = {
    async createContainer(_t, _ig, fields) {
      calls.push("create")
      if (state.failCreate) throw state.failCreate
      containers.push(fields)
      return { id: `c${containers.length}` }
    },
    async containerStatus() {
      calls.push("status")
      return { status_code: state.statuses.shift() ?? "FINISHED" }
    },
    async publish(_t, _ig, id) {
      calls.push(`publish:${id}`)
      if (state.failPublish) throw state.failPublish
      return { id: "media1" }
    },
    async permalink() {
      return "https://instagram.com/p/abc"
    },
    async comment(_t, m, text) {
      calls.push(`comment:${m}:${text}`)
      if (state.failComment) throw new Error("comments off")
      return { id: "cm1" }
    },
    async quota() {
      calls.push("quota")
      return state.quota
    },
  }
  return { pub, calls, containers, state }
}

describe("posts panel, phase 3 (publish now)", () => {
  let db: Db
  let userId: string
  let accA: string
  let deps: CoordinatorDeps
  let f: ReturnType<typeof fakePublisher>
  const actor = { userId: "", keyId: null, keyName: "panel" }

  const account = async (ig: string, platform = "instagram_fb") =>
    (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform) values ($1, $2, $3, $4, now() + interval '60 days', $5) returning id`, [userId, ig, `u-${ig}`, encrypt("secret-token", KEY), platform]))[0].id

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    f = fakePublisher()
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), publisherFor: () => f.pub, publishWait: { waitMs: 0, pollMs: 0, sleep: async () => {} } }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    actor.userId = userId
    accA = await account("ig-a")
  })

  const call = (method: string, path: string, body?: unknown, auth: string | null = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const approved = async (acc = accA, body: Record<string, unknown> = {}) => {
    const id = b(await call("POST", `/accounts/${acc}/posts`, { type: "image", mediaUrls: [JPG], caption: "Oi", hashtags: "#a", ...body })).post.id as string
    await call("POST", `/accounts/${acc}/posts/${id}/approve`, { confirmedByOwner: true })
    return id
  }
  const on = async (...m: ("posts" | "publishing")[]) => {
    for (const x of m) await setSwitch(db, actor, accA, x, true)
  }
  const row = async (id: string) => (await db.query<any>(`select * from social_posts where id = $1`, [id]))[0] // eslint-disable-line @typescript-eslint/no-explicit-any
  const publish = (id: string, acc = accA, auth?: string | null) => call("POST", `/accounts/${acc}/posts/${id}/publish`, {}, auth)

  it("publishing off: 422 publishing_disabled, nothing is sent to Meta, the draft stays", async () => {
    const id = await approved()
    const r = await publish(id)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("publishing_disabled")
    expect(f.calls).toEqual([])
    expect((await row(id)).status).toBe("approved")
    await on("publishing")
    const r2 = await publish(id)
    expect(b(r2).error.code).toBe("posts_disabled")
    expect(f.calls).toEqual([])
  })

  it("without approval: 422 not_approved, nothing sent", async () => {
    await on("posts", "publishing")
    const id = b(await call("POST", `/accounts/${accA}/posts`, { type: "image", mediaUrls: [JPG] })).post.id
    const r = await publish(id)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("not_approved")
    expect(f.calls).toEqual([])
  })

  it("publishes an image: caption with hashtags, media id and permalink saved, first comment after, audited", async () => {
    await on("posts", "publishing")
    const id = await approved(accA, { firstComment: "Link na bio" })
    const r = await publish(id)
    expect(r.status).toBe(200)
    expect(b(r).post).toMatchObject({ status: "published", mediaId: "media1", permalink: "https://instagram.com/p/abc" })
    expect(f.containers[0]).toEqual({ image_url: JPG, caption: "Oi\n\n#a" })
    expect(f.calls).toEqual(["quota", "create", "status", "publish:c1", "comment:media1:Link na bio"])
    const p = await row(id)
    expect(p.published_at).toBeTruthy()
    expect(p.container_id).toBeNull()
    expect((await db.query(`select action from coordinator_audit where action = 'post.publish'`)).length).toBe(1)
    expect((await publish(id)).status).toBe(409) // already published, never twice
    expect(f.calls.filter((c) => c.startsWith("publish:"))).toHaveLength(1)
  })

  it("a failed first comment does not undo the post", async () => {
    await on("posts", "publishing")
    f.state.failComment = true
    const id = await approved(accA, { firstComment: "x" })
    expect((await publish(id)).status).toBe(200)
    expect((await row(id)).status).toBe("published")
    const log = await db.query<{ ok: boolean; error: string | null }>(`select ok, error from social_post_attempts where post_id = $1`, [id])
    expect(log.some((a) => a.error?.includes("first comment"))).toBe(true)
  })

  it("Reel: waits for Meta, publishes only a finished container", async () => {
    await on("posts", "publishing")
    f.state.statuses = ["IN_PROGRESS", "IN_PROGRESS", "FINISHED"]
    deps.publishWait = { waitMs: 60_000, pollMs: 0, sleep: async () => {} }
    const id = await approved(accA, { type: "reel", mediaUrls: [MP4] })
    const r = await publish(id)
    expect(r.status).toBe(200)
    expect(f.containers[0]).toMatchObject({ media_type: "REELS", video_url: MP4, share_to_feed: "true" })
    expect(f.calls.filter((c) => c === "status")).toHaveLength(3)
    expect(f.calls.indexOf("publish:c1")).toBeGreaterThan(f.calls.lastIndexOf("status"))
  })

  it("Reel still processing: 202, nothing published, the container is kept and the next call resumes it", async () => {
    await on("posts", "publishing")
    f.state.statuses = ["IN_PROGRESS"]
    const id = await approved(accA, { type: "reel", mediaUrls: [MP4] })
    const r = await publish(id)
    expect(r.status).toBe(202)
    expect(b(r).processing).toBe(true)
    expect(f.calls.some((c) => c.startsWith("publish:"))).toBe(false)
    expect(await row(id)).toMatchObject({ status: "approved", container_id: "c1" })
    const r2 = await publish(id)
    expect(r2.status).toBe(200)
    expect(f.containers).toHaveLength(1) // no second container
    expect(f.calls).toContain("publish:c1")
  })

  it("carousel: one child container per item, then the parent", async () => {
    await on("posts", "publishing")
    const id = await approved(accA, { type: "carousel", mediaUrls: [JPG, MP4] })
    expect((await publish(id)).status).toBe(200)
    expect(f.containers[0]).toEqual({ is_carousel_item: "true", image_url: JPG })
    expect(f.containers[1]).toEqual({ is_carousel_item: "true", media_type: "VIDEO", video_url: MP4 })
    expect(f.containers[2]).toMatchObject({ media_type: "CAROUSEL", children: "c1,c2", caption: "Oi\n\n#a" })
    expect(f.calls).toContain("publish:c3")
  })

  it("Meta rejects: failed with Meta's reason (no token in it), draft content kept, attempt logged", async () => {
    await on("posts", "publishing")
    f.state.failCreate = new IgError("Media URL could not be fetched access_token=secret-token", 400, 9004)
    const id = await approved()
    const r = await publish(id)
    expect(r.status).toBe(502)
    const p = await row(id)
    expect(p).toMatchObject({ status: "failed", caption: "Oi" })
    expect(p.error).toContain("Media URL could not be fetched")
    expect(p.error).not.toContain("secret-token")
    expect(JSON.stringify(b(r))).not.toContain("secret-token")
    expect((await db.query<{ ok: boolean }>(`select ok from social_post_attempts where post_id = $1`, [id]))[0].ok).toBe(false)
    // the owner can try again once fixed
    f.state.failCreate = null
    expect((await publish(id)).status).toBe(200)
  })

  it("expired login: 409 meta_login_expired", async () => {
    await on("posts", "publishing")
    f.state.failCreate = new IgError("Error validating access token", 400, 190)
    const r = await publish(await approved())
    expect(r.status).toBe(409)
    expect(b(r).error.code).toBe("meta_login_expired")
  })

  it("rate limit from Meta: 429 with Retry-After, the post is kept as approved", async () => {
    await on("posts", "publishing")
    f.state.failPublish = new IgError("Application request limit reached", 400, 4)
    const id = await approved()
    const r = await publish(id)
    expect(r.status).toBe(429)
    expect(r.headers?.["Retry-After"]).toBeTruthy()
    expect((await row(id)).status).toBe("approved")
  })

  it("publishing quota used up: 429 before creating anything", async () => {
    await on("posts", "publishing")
    f.state.quota = { used: 100, total: 100, windowSeconds: 86400 }
    const id = await approved()
    const r = await publish(id)
    expect(r.status).toBe(429)
    expect(r.headers?.["Retry-After"]).toBe("86400")
    expect(f.calls).toEqual(["quota"])
    expect((await row(id)).status).toBe("approved")
  })

  it("a post being sent right now is not sent twice", async () => {
    await on("posts", "publishing")
    const id = await approved()
    await db.query(`update social_posts set status = 'publishing', updated_at = now() where id = $1`, [id])
    expect((await publish(id)).status).toBe(409)
    expect(f.calls).toEqual([])
  })

  it("read key 403, other account's post 404, Facebook Page without permission", async () => {
    await on("posts", "publishing")
    const id = await approved()
    const k = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    expect((await publish(id, accA, `Bearer ${k.value}`)).status).toBe(403)
    const accB = await account("ig-b")
    expect((await publish(id, accB)).status).toBe(404)
    // a Facebook Page without the publishing permission: nothing is sent (the Page flow is tested in posts-facebook.test.ts)
    const page = await account("pg-1", "facebook")
    await setSwitch(db, actor, page, "posts", true)
    await setSwitch(db, actor, page, "publishing", true)
    const pid = await approved(page)
    const r = await publish(pid, page)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("missing_permission")
    expect(f.calls).toEqual([])
  })
})
