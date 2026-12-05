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
import { runScheduledPosts, parseScheduledAt } from "./posts-schedule"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const JPG = "https://cdn.example.com/a.jpg"
const MP4 = "https://cdn.example.com/v.mp4"
const T0 = new Date("2026-12-10T12:00:00Z")

function fakePublisher() {
  const calls: string[] = []
  const state = { statuses: [] as string[], failCreate: null as Error | null }
  let n = 0
  const pub: InstagramPublisher = {
    async createContainer(_t, _ig, fields) {
      calls.push(`create:${fields.image_url ?? fields.video_url}`)
      if (state.failCreate) throw state.failCreate
      return { id: `c${++n}` }
    },
    async containerStatus() {
      return { status_code: state.statuses.shift() ?? "FINISHED" }
    },
    async publish(_t, _ig, id) {
      calls.push(`publish:${id}`)
      return { id: `m-${id}` }
    },
    async permalink() {
      return "https://instagram.com/p/x"
    },
    async comment() {
      return { id: "cm" }
    },
    async quota() {
      return null
    },
  }
  return { pub, calls, state }
}

describe("posts panel, phase 4 (schedule)", () => {
  let db: Db
  let userId: string
  let accA: string
  let deps: CoordinatorDeps
  let f: ReturnType<typeof fakePublisher>
  let clock: Date
  const actor = { userId: "", keyId: null, keyName: "panel" }

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    f = fakePublisher()
    clock = new Date(T0)
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), publisherFor: () => f.pub, publishWait: { waitMs: 0, pollMs: 0, sleep: async () => {} }, now: () => clock }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    actor.userId = userId
    accA = (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform) values ($1, 'ig-a', 'rick', $2, now() + interval '60 days', 'instagram_fb') returning id`, [userId, encrypt("tok", KEY)]))[0].id
  })

  const call = (method: string, path: string, body?: unknown, auth: string | null = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const on = async () => {
    await setSwitch(db, actor, accA, "posts", true)
    await setSwitch(db, actor, accA, "publishing", true)
  }
  const approved = async (body: Record<string, unknown> = {}) => {
    const id = b(await call("POST", `/accounts/${accA}/posts`, { type: "image", mediaUrls: [JPG], caption: "Oi", ...body })).post.id as string
    await call("POST", `/accounts/${accA}/posts/${id}/approve`, { confirmedByOwner: true })
    return id
  }
  const schedule = (id: string, at: unknown, auth?: string | null) => call("POST", `/accounts/${accA}/posts/${id}/schedule`, { scheduledAt: at }, auth)
  const row = async (id: string) => (await db.query<any>(`select * from social_posts where id = $1`, [id]))[0] // eslint-disable-line @typescript-eslint/no-explicit-any
  const cycle = () => runScheduledPosts({ db, encKey: KEY, publisherFor: () => f.pub, waitMs: 0, pollMs: 0, sleep: async () => {}, now: () => clock })
  const at = (mins: number) => new Date(T0.getTime() + mins * 60_000).toISOString()

  it("parses Brasília time when no offset is given, and refuses the past", () => {
    const r = parseScheduledAt("2026-12-10T15:00", T0)
    expect(r.ok && r.at.toISOString()).toBe("2026-12-10T18:00:00.000Z")
    const z = parseScheduledAt("2026-12-10T15:00:00-03:00", T0)
    expect(z.ok && z.at.toISOString()).toBe("2026-12-10T18:00:00.000Z")
    expect(parseScheduledAt("2026-12-10T11:00:00Z", T0).ok).toBe(false)
    expect(parseScheduledAt("amanhã", T0).ok).toBe(false)
    expect(parseScheduledAt(undefined, T0).ok).toBe(false)
  })

  it("schedule needs approval, a future time and the switches on", async () => {
    const draft = b(await call("POST", `/accounts/${accA}/posts`, { type: "image", mediaUrls: [JPG] })).post.id
    expect(b(await schedule(draft, at(30))).error.code).toBe("not_approved")
    const id = await approved()
    expect((await schedule(id, at(-5))).status).toBe(422)
    expect(b(await schedule(id, at(30))).error.code).toBe("publishing_disabled") // switches are off by default
    expect((await row(id)).status).toBe("approved")
    await on()
    const r = await schedule(id, "2026-12-10T15:00")
    expect(r.status).toBe(200)
    expect(b(r).post).toMatchObject({ status: "scheduled", scheduledAt: "2026-12-10T18:00:00.000Z" })
    expect((await schedule(id, at(60))).status).toBe(409) // already scheduled
    expect((await db.query(`select 1 from coordinator_audit where action = 'post.schedule'`)).length).toBe(1)
  })

  it("cancel-schedule goes back to approved and nothing is published", async () => {
    await on()
    const id = await approved()
    await schedule(id, at(30))
    expect((await call("POST", `/accounts/${accA}/posts/${id}/cancel-schedule`)).status).toBe(200)
    expect(await row(id)).toMatchObject({ status: "approved", scheduled_at: null })
    expect((await call("POST", `/accounts/${accA}/posts/${id}/cancel-schedule`)).status).toBe(409)
    clock = new Date(T0.getTime() + 3_600_000)
    await cycle()
    expect(f.calls).toEqual([])
  })

  it("a read key cannot schedule or cancel; another account's post is 404", async () => {
    await on()
    const id = await approved()
    const k = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    expect((await schedule(id, at(30), `Bearer ${k.value}`)).status).toBe(403)
    expect((await call("POST", `/accounts/${accA}/posts/${id}/cancel-schedule`, {}, `Bearer ${k.value}`)).status).toBe(403)
    const other = (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-b', 'b', $2, now()) returning id`, [userId, encrypt("t", KEY)]))[0].id
    expect((await call("POST", `/accounts/${other}/posts/${id}/schedule`, { scheduledAt: at(30) })).status).toBe(404)
  })

  it("the worker never publishes early, and publishes due posts in order of their time", async () => {
    await on()
    const late = await approved({ mediaUrls: ["https://cdn.example.com/late.jpg"] })
    const early = await approved({ mediaUrls: ["https://cdn.example.com/early.jpg"] })
    await schedule(late, at(60))
    await schedule(early, at(30))
    await cycle()
    expect(f.calls).toEqual([]) // not yet
    clock = new Date(T0.getTime() + 31 * 60_000)
    await cycle()
    expect(f.calls.filter((c) => c.startsWith("create"))).toEqual(["create:https://cdn.example.com/early.jpg"])
    expect((await row(early)).status).toBe("published")
    expect((await row(late)).status).toBe("scheduled")
    clock = new Date(T0.getTime() + 61 * 60_000)
    await cycle()
    expect((await row(late)).status).toBe("published")
    expect((await db.query(`select key_name from coordinator_audit where action = 'post.publish'`)).every((r: any) => r.key_name === "scheduler")).toBe(true) // eslint-disable-line @typescript-eslint/no-explicit-any
  })

  it("switch off at the time: stays scheduled (not failed) and goes out after the owner turns it on", async () => {
    await on()
    const id = await approved()
    await schedule(id, at(10))
    await setSwitch(db, actor, accA, "publishing", false)
    clock = new Date(T0.getTime() + 20 * 60_000)
    await cycle()
    expect(f.calls).toEqual([])
    expect((await row(id)).status).toBe("scheduled")
    await setSwitch(db, actor, accA, "publishing", true)
    await cycle()
    expect((await row(id)).status).toBe("published")
  })

  it("posts switch off at the time also keeps it scheduled", async () => {
    await on()
    const id = await approved()
    await schedule(id, at(10))
    await setSwitch(db, actor, accA, "posts", false)
    clock = new Date(T0.getTime() + 20 * 60_000)
    await cycle()
    expect((await row(id)).status).toBe("scheduled")
    expect(f.calls).toEqual([])
  })

  it("Meta failure: retried at most 2 more times, 5 minutes apart, then it stays failed with the reason", async () => {
    await on()
    f.state.failCreate = new IgError("Media could not be fetched", 400, 9004)
    const id = await approved()
    await schedule(id, at(10))
    clock = new Date(T0.getTime() + 11 * 60_000)
    await cycle() // attempt 1
    expect(await row(id)).toMatchObject({ status: "scheduled", attempts: 1 })
    await cycle() // too soon: waits
    expect(f.calls).toHaveLength(1)
    clock = new Date(clock.getTime() + 6 * 60_000)
    await cycle() // attempt 2
    expect(await row(id)).toMatchObject({ status: "scheduled", attempts: 2 })
    clock = new Date(clock.getTime() + 6 * 60_000)
    await cycle() // attempt 3
    const p = await row(id)
    expect(p).toMatchObject({ status: "failed", attempts: 3, caption: "Oi" })
    expect(p.error).toContain("Media could not be fetched")
    clock = new Date(clock.getTime() + 60 * 60_000)
    await cycle()
    expect(f.calls).toHaveLength(3) // no fourth try on its own
  })

  it("a Reel still processing is not a failure: it waits and keeps its attempts", async () => {
    await on()
    f.state.statuses = ["IN_PROGRESS"]
    const id = await approved({ type: "reel", mediaUrls: [MP4] })
    await schedule(id, at(10))
    clock = new Date(T0.getTime() + 11 * 60_000)
    await cycle()
    expect(await row(id)).toMatchObject({ status: "scheduled", attempts: 0 })
    expect(f.calls.some((c) => c.startsWith("publish"))).toBe(false)
    await cycle()
    expect((await row(id)).status).toBe("published")
  })
})
