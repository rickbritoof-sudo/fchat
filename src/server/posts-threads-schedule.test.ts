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
import { runScheduledPosts } from "./posts-schedule"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const T0 = new Date("2026-12-10T12:00:00Z")
const AT = "2026-12-10T15:00:00Z"
const min = (n: number) => new Date(new Date(AT).getTime() + n * 60_000)

describe("posts panel, Threads phase 5 (scheduling)", () => {
  let db: Db
  let userId: string
  let th: string
  let thNoPerm: string
  let ig: string
  let deps: CoordinatorDeps
  let calls: string[]
  let fail: Error | null
  let readKey: string
  const actor = { userId: "", keyId: null, keyName: "panel" }

  const account = async (id: string, platform: string, scopes: string[]) =>
    (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, scopes) values ($1, $2, $3, $4, now() + interval '60 days', $5, $6) returning id`, [userId, id, `n-${id}`, encrypt("tok", KEY), platform, scopes]))[0].id

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    calls = []
    fail = null
    const pub: InstagramPublisher = {
      async createContainer(_t, u, f) {
        calls.push(`th:container:${u}:${f.text ?? ""}`)
        if (fail) throw fail
        return { id: "c1" }
      },
      async containerStatus() {
        return { status_code: "FINISHED" }
      },
      async publish(_t, u) {
        calls.push(`th:publish:${u}`)
        return { id: "t1" }
      },
      async permalink() {
        return "https://www.threads.com/@x/post/t1"
      },
      async comment() {
        return { id: "r" }
      },
      async quota() {
        return null
      },
    }
    const igPub = new Proxy({}, { get: (_t, k) => async () => void calls.push(`ig:${String(k)}`) }) as unknown as InstagramPublisher
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), publisherFor: () => igPub, threadsPublisher: pub, publishWait: { waitMs: 0, pollMs: 0, sleep: async () => {} }, now: () => T0 }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    actor.userId = userId
    th = await account("th-1", "threads", ["threads_basic", "threads_content_publish"])
    thNoPerm = await account("th-2", "threads", ["threads_basic"])
    ig = await account("ig-1", "instagram_fb", [])
    for (const a of [th, thNoPerm, ig]) {
      await setSwitch(db, actor, a, "posts", true)
      await setSwitch(db, actor, a, "publishing", true)
    }
    const k = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    readKey = k.value
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) => handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const row = async (id: string) => (await db.query<any>(`select * from social_posts where id = $1`, [id]))[0] // eslint-disable-line @typescript-eslint/no-explicit-any
  const approved = async (acc = th, caption = "Olá Threads") => {
    const id = b(await call("POST", `/accounts/${acc}/posts`, { type: "text", caption })).post.id as string
    await call("POST", `/accounts/${acc}/posts/${id}/approve`, { confirmedByOwner: true })
    return id
  }
  const schedule = (id: string, acc = th, at = AT) => call("POST", `/accounts/${acc}/posts/${id}/schedule`, { scheduledAt: at, confirmedByOwner: true })
  const run = (now: Date) => runScheduledPosts({ db, encKey: KEY, publisherFor: deps.publisherFor!, threadsPublisher: deps.threadsPublisher, waitMs: 0, pollMs: 0, sleep: async () => {}, now: () => now })

  it("schedules an approved Threads post and publishes it at its time, never before", async () => {
    const id = await approved()
    const r = await schedule(id)
    expect(r.status).toBe(200)
    expect(b(r).post).toMatchObject({ status: "scheduled", scheduledAt: new Date(AT).toISOString() })
    expect(await run(min(-1))).toBe(0)
    expect(calls).toEqual([]) // one minute early: nothing sent
    expect(await run(min(1))).toBe(1)
    expect(calls).toEqual(["th:container:th-1:Olá Threads", "th:publish:th-1"])
    expect(await row(id)).toMatchObject({ status: "published", media_id: "t1" })
    expect(calls.some((c) => c.startsWith("ig:"))).toBe(false)
    expect(await run(min(10))).toBe(0) // not sent twice
  })

  it("needs the owner's approval first", async () => {
    const id = b(await call("POST", `/accounts/${th}/posts`, { type: "text", caption: "x" })).post.id
    const r = await schedule(id)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("not_approved")
  })

  it("switch off when scheduling: 422 publishing_disabled, nothing stored", async () => {
    const id = await approved()
    await setSwitch(db, actor, th, "publishing", false)
    const r = await schedule(id)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("publishing_disabled")
    expect((await row(id)).status).toBe("approved")
  })

  it("switch turned off after scheduling: the post waits (never failed) and goes out once it is back on", async () => {
    const id = await approved()
    await schedule(id)
    await setSwitch(db, actor, th, "publishing", false)
    expect(await run(min(1))).toBe(0)
    expect(calls).toEqual([])
    expect((await row(id)).status).toBe("scheduled")
    await setSwitch(db, actor, th, "publishing", true)
    expect(await run(min(2))).toBe(1)
    expect((await row(id)).status).toBe("published")
  })

  it("a profile without threads_content_publish cannot schedule", async () => {
    const id = await approved(thNoPerm)
    const r = await schedule(id, thNoPerm)
    expect(r.status).toBe(422)
    expect(b(r).error.code).toBe("missing_permission")
    expect(calls).toEqual([])
  })

  it("cancel brings it back to approved and nothing is sent", async () => {
    const id = await approved()
    await schedule(id)
    expect((await call("POST", `/accounts/${th}/posts/${id}/cancel-schedule`, {})).status).toBe(200)
    expect((await row(id)).status).toBe("approved")
    expect(await run(min(5))).toBe(0)
    expect(calls).toEqual([])
  })

  it("a failing Meta call is retried at most 3 times, 5 minutes apart, and keeps the draft with the reason", async () => {
    const id = await approved()
    await schedule(id)
    fail = new IgError("Invalid text", 400, 100)
    await run(min(1))
    expect((await row(id)).status).toBe("scheduled") // retry later
    await run(min(2)) // too soon: the retry waits 5 minutes
    expect(calls.filter((c) => c.includes("container"))).toHaveLength(1)
    await run(min(7))
    await run(min(13))
    expect(calls.filter((c) => c.includes("container"))).toHaveLength(3)
    expect(await row(id)).toMatchObject({ status: "failed", error: "Invalid text" })
    await run(min(30))
    expect(calls.filter((c) => c.includes("container"))).toHaveLength(3) // stopped
  })

  it("a destination that fails does not stop the other one scheduled from the same draft", async () => {
    const th2 = await account("th-3", "threads", ["threads_basic", "threads_content_publish"])
    await setSwitch(db, actor, th2, "posts", true)
    await setSwitch(db, actor, th2, "publishing", true)
    const g = b(await call("POST", `/accounts/${th}/posts`, { type: "text", caption: "Grupo", destinations: [th2] }))
    expect(g.ok).toBe(true)
    const ids = Object.fromEntries(g.posts.map((p: any) => [p.accountId, p.id])) // eslint-disable-line @typescript-eslint/no-explicit-any
    for (const acc of [th, th2]) {
      await call("POST", `/accounts/${acc}/posts/${ids[acc]}/approve`, { confirmedByOwner: true })
      expect((await schedule(ids[acc], acc)).status).toBe(200)
    }
    // the first call to Meta (the first destination) fails, the second goes through
    let first = true
    const orig = deps.threadsPublisher!.createContainer
    deps.threadsPublisher!.createContainer = async (...a) => {
      if (first) {
        first = false
        throw new IgError("boom", 400, 100)
      }
      return orig(...a)
    }
    await run(min(1))
    const states = [(await row(ids[th])).status, (await row(ids[th2])).status].sort()
    expect(states).toEqual(["published", "scheduled"]) // one waits for its retry, the other is out
  })

  it("a read-only key cannot schedule or cancel", async () => {
    const id = await approved()
    expect((await call("POST", `/accounts/${th}/posts/${id}/schedule`, { scheduledAt: AT, confirmedByOwner: true }, `Bearer ${readKey}`)).status).toBe(403)
    await schedule(id)
    expect((await call("POST", `/accounts/${th}/posts/${id}/cancel-schedule`, {}, `Bearer ${readKey}`)).status).toBe(403)
  })

  it("an account never schedules another account's post", async () => {
    const id = await approved()
    const r = await schedule(id, thNoPerm)
    expect(r.status).toBe(404)
  })
})
