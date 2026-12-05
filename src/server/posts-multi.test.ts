import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { IgError } from "./instagram"
import type { InstagramPublisher } from "./instagram-publish"
import { createKey } from "./coordinator-keys"
import { setSwitch } from "./switches"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const JPG = "https://cdn.example.com/a.jpg"
const T0 = new Date("2026-12-10T12:00:00Z")

function fakePub(tag: string, log: string[]) {
  const state = { fail: null as Error | null }
  const pub: InstagramPublisher = {
    async createContainer(_t, u, f) {
      log.push(`${tag}:container:${u}:${f.image_url ?? ""}`)
      if (state.fail) throw state.fail
      return { id: `${tag}-c` }
    },
    async containerStatus() {
      return { status_code: "FINISHED" }
    },
    async publish(_t, u) {
      log.push(`${tag}:publish:${u}`)
      return { id: `${tag}-m` }
    },
    async permalink(_t, id) {
      return `https://x/${id}`
    },
    async comment() {
      return { id: "c" }
    },
    async quota() {
      return null
    },
  }
  return { pub, state }
}

describe("posts panel, Threads phase 4 (several destinations)", () => {
  let db: Db
  let userId: string
  let ig: string
  let th: string
  let other: string // another user's Threads account
  let deps: CoordinatorDeps
  let log: string[]
  let igF: ReturnType<typeof fakePub>
  let thF: ReturnType<typeof fakePub>
  let readKey: string
  const actor = { userId: "", keyId: null, keyName: "panel" }

  const account = async (uid: string, id: string, platform: string, scopes: string[]) =>
    (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, scopes) values ($1, $2, $3, $4, now() + interval '60 days', $5, $6) returning id`, [uid, id, `n-${id}`, encrypt("tok", KEY), platform, scopes]))[0].id

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    log = []
    igF = fakePub("ig", log)
    thF = fakePub("th", log)
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), publisherFor: () => igF.pub, threadsPublisher: thF.pub, publishWait: { waitMs: 0, pollMs: 0, sleep: async () => {} }, now: () => T0 }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    const [{ id: u2 }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('outra@x.com', 'x') returning id`)
    actor.userId = userId
    ig = await account(userId, "ig-1", "instagram_fb", [])
    th = await account(userId, "th-1", "threads", ["threads_basic", "threads_content_publish"])
    other = await account(u2, "th-9", "threads", ["threads_basic", "threads_content_publish"])
    for (const a of [ig, th, other]) {
      await setSwitch(db, actor, a, "posts", true)
      await setSwitch(db, actor, a, "publishing", true)
    }
    const k = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    readKey = k.value
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) => handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const group = async () => {
    const r = await call("POST", `/accounts/${ig}/posts`, { type: "image", mediaUrls: [JPG], caption: "Oi", destinations: [th] })
    expect(r.status).toBe(200)
    return b(r)
  }
  const approve = (acc: string, id: string) => call("POST", `/accounts/${acc}/posts/${id}/approve`, { confirmedByOwner: true })
  const publish = (acc: string, id: string) => call("POST", `/accounts/${acc}/posts/${id}/publish`, {})
  const byAcc = (g: Record<string, any>, acc: string) => g.posts.find((p: any) => p.accountId === acc).id as string // eslint-disable-line @typescript-eslint/no-explicit-any

  it("one draft per destination, linked, each in its own account", async () => {
    const g = await group()
    expect(g.posts).toHaveLength(2)
    expect(new Set(g.posts.map((p: any) => p.groupId))).toEqual(new Set([g.groupId])) // eslint-disable-line @typescript-eslint/no-explicit-any
    const igList = b(await call("GET", `/accounts/${ig}/posts`))
    const thList = b(await call("GET", `/accounts/${th}/posts`))
    expect(igList.posts).toHaveLength(1)
    expect(thList.posts).toHaveLength(1)
    expect(igList.posts[0].accountId).toBe(ig)
    expect(thList.posts[0].accountId).toBe(th)
    const detail = b(await call("GET", `/accounts/${th}/posts/${byAcc(g, th)}`))
    expect(detail.post.siblings).toEqual([expect.objectContaining({ accountId: ig, platform: "instagram", status: "draft" })])
  })

  it("approving and publishing one destination does not touch the other", async () => {
    const g = await group()
    const igPost = byAcc(g, ig)
    const thPost = byAcc(g, th)
    await approve(th, thPost) // only Threads approved
    expect((await publish(th, thPost)).status).toBe(200)
    expect(log.filter((l) => l.startsWith("ig:"))).toEqual([]) // Instagram was never called
    expect((await publish(ig, igPost)).status).toBe(422) // not approved yet
    expect(b(await call("GET", `/accounts/${ig}/posts/${igPost}`)).post.status).toBe("draft")
    expect(b(await call("GET", `/accounts/${ig}/posts/${igPost}`)).post.siblings[0]).toMatchObject({ status: "published" })
  })

  it("a destination that fails does not block the others, and keeps its own error", async () => {
    const g = await group()
    const igPost = byAcc(g, ig)
    const thPost = byAcc(g, th)
    await approve(ig, igPost)
    await approve(th, thPost)
    igF.state.fail = new IgError("Invalid image", 400, 100)
    expect((await publish(ig, igPost)).status).toBe(502)
    expect((await publish(th, thPost)).status).toBe(200)
    expect(b(await call("GET", `/accounts/${ig}/posts/${igPost}`)).post).toMatchObject({ status: "failed", error: "Invalid image" })
    expect(b(await call("GET", `/accounts/${th}/posts/${thPost}`)).post).toMatchObject({ status: "published", error: null })
  })

  it("a destination with its switch off is refused and nothing is created", async () => {
    await setSwitch(db, actor, th, "publishing", false)
    const r = await call("POST", `/accounts/${ig}/posts`, { type: "image", mediaUrls: [JPG], destinations: [th] })
    expect(r.status).toBe(422)
    expect(b(r).destinations).toEqual([expect.objectContaining({ accountId: ig, ok: true }), expect.objectContaining({ accountId: th, ok: false })])
    expect(b(r).destinations[1].error).toContain("destination_disabled")
    expect(await db.query(`select 1 from social_posts`)).toHaveLength(0)
  })

  it("a destination that cannot take the post says so; one kind never gets the other's rules", async () => {
    // Instagram takes only jpg, Threads takes png: a png draft is refused by Instagram, nothing is created
    const r = await call("POST", `/accounts/${ig}/posts`, { type: "image", mediaUrls: ["https://cdn.example.com/a.png"], destinations: [th] })
    expect(r.status).toBe(422)
    expect(b(r).destinations.find((d: any) => d.accountId === ig).ok).toBe(false) // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await db.query(`select 1 from social_posts`)).toHaveLength(0)
  })

  it("another user's account is never a destination", async () => {
    const r = await call("POST", `/accounts/${ig}/posts`, { type: "image", mediaUrls: [JPG], destinations: [other] })
    expect(r.status).toBe(422)
    expect(b(r).destinations.find((d: any) => d.accountId === other).error).toBe("account not found") // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await db.query(`select 1 from social_posts`)).toHaveLength(0)
    // and a path account of another user is refused too
    expect([403, 404]).toContain((await call("POST", `/accounts/${other}/posts`, { type: "text", caption: "x", destinations: [th] })).status)
    expect(await db.query(`select 1 from social_posts`)).toHaveLength(0)
  })

  it("a read-only key cannot create a multi-destination draft", async () => {
    const r = await call("POST", `/accounts/${ig}/posts`, { type: "image", mediaUrls: [JPG], destinations: [th] }, `Bearer ${readKey}`)
    expect(r.status).toBe(403)
    expect(await db.query(`select 1 from social_posts`)).toHaveLength(0)
  })

  it("without destinations it behaves as before: one draft, no group", async () => {
    const r = await call("POST", `/accounts/${ig}/posts`, { type: "image", mediaUrls: [JPG] })
    expect(b(r).post.groupId).toBeNull()
    expect((await call("POST", `/accounts/${ig}/posts`, { type: "image", mediaUrls: [JPG], destinations: [] })).status).toBe(200)
  })

  it("deleting one draft leaves the other destination alone", async () => {
    const g = await group()
    expect((await call("DELETE", `/accounts/${ig}/posts/${byAcc(g, ig)}`)).status).toBe(200)
    expect(await db.query(`select 1 from social_posts where id = $1`, [byAcc(g, th)])).toHaveLength(1)
  })
})
