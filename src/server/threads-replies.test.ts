import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { setSwitch } from "./switches"
import { THREADS_SCOPES, threadsLacksReplyScopes, type ThreadsReply } from "./threads"
import { fromApiReply, ingestThreadsWebhook, pollThreadsReplies, threadsWebhookItems, POLL_MIN_MINUTES } from "./threads-replies"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const T0 = new Date("2026-12-10T12:00:00Z")
const min = (n: number) => new Date(T0.getTime() + n * 60_000)

describe("Threads replies (phase 6a, receiving)", () => {
  let db: Db
  let userId: string
  let th: string
  let thOld: string
  let other: string
  let ig: string
  const actor = { userId: "", keyId: null, keyName: "panel" }
  const account = async (uid: string, id: string, username: string, platform: string, scopes: string[]) =>
    (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, scopes) values ($1, $2, $3, $4, now() + interval '60 days', $5, $6) returning id`, [uid, id, username, encrypt("tok", KEY), platform, scopes]))[0].id

  const conv = (rows: Partial<ThreadsReply>[]): ThreadsReply[] => rows.map((r, i) => ({ id: `r${i}`, is_reply: true, ...r }))
  function fakeClient(byPost: Record<string, ThreadsReply[]>, posts = Object.keys(byPost)) {
    const calls: string[] = []
    return {
      calls,
      client: {
        async listOwnPosts() {
          calls.push("posts")
          return { data: posts.map((id) => ({ id, timestamp: T0.toISOString() })) }
        },
        async listConversation(_t: string, id: string) {
          calls.push(`conv:${id}`)
          return { data: byPost[id] ?? [] }
        },
      },
    }
  }
  const rows = (acc: string) => db.query<any>(`select * from threads_replies where ig_account_id = $1 order by reply_id`, [acc]) // eslint-disable-line @typescript-eslint/no-explicit-any

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    const [{ id: u2 }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('outra@x.com', 'x') returning id`)
    actor.userId = userId
    th = await account(userId, "th-1", "rick", "threads", THREADS_SCOPES)
    thOld = await account(userId, "th-2", "antiga", "threads", ["threads_basic", "threads_content_publish"]) // connected before the reply permissions
    other = await account(u2, "th-9", "outra", "threads", THREADS_SCOPES)
    ig = await account(userId, "ig-1", "sares", "instagram_fb", [])
    for (const a of [th, thOld]) await setSwitch(db, actor, a, "automation", true)
    await setSwitch(db, actor, other, "automation", false)
  })

  it("reading stores each reply of someone else once, never our own, never twice", async () => {
    const f = fakeClient({ p1: conv([{ id: "a", username: "maria", text: "quero", root_post: { id: "p1" }, replied_to: { id: "p1" } }, { id: "b", username: "rick", text: "obrigado" }, { id: "c", username: "joao", text: "eu tb", is_reply_owned_by_me: true }, { id: "d", username: "ana", text: "oi", hide_status: "HIDDEN" }]) })
    expect(await pollThreadsReplies({ db, encKey: KEY, client: f.client, now: () => T0 })).toBe(1)
    const r = await rows(th)
    expect(r).toHaveLength(1)
    expect(r[0]).toMatchObject({ reply_id: "a", root_post_id: "p1", username: "maria", text: "quero", status: "new", source: "poll" })
    // next cycle after the minimum wait: the same reply is not stored again
    expect(await pollThreadsReplies({ db, encKey: KEY, client: f.client, now: () => min(POLL_MIN_MINUTES + 1) })).toBe(0)
    expect(await rows(th)).toHaveLength(1)
  })

  it("an account is read at most once every few minutes", async () => {
    const f = fakeClient({ p1: conv([{ id: "a", username: "maria" }]) })
    await pollThreadsReplies({ db, encKey: KEY, client: f.client, now: () => T0 })
    await pollThreadsReplies({ db, encKey: KEY, client: f.client, now: () => min(1) })
    expect(f.calls.filter((c) => c === "posts")).toHaveLength(1)
  })

  it("automation switch off: nothing is read; accounts without the reply permissions are skipped", async () => {
    await setSwitch(db, actor, th, "automation", false)
    const f = fakeClient({ p1: conv([{ id: "a", username: "maria" }]) })
    expect(await pollThreadsReplies({ db, encKey: KEY, client: f.client, now: () => T0 })).toBe(0)
    expect(f.calls).toEqual([]) // th is off, thOld lacks the permissions, other is off
  })

  it("a failing read of one account does not stop the others", async () => {
    await setSwitch(db, actor, other, "automation", true) // two accounts are read: the first call fails, the second goes on
    let n = 0
    const client = {
      async listOwnPosts() {
        if (++n === 1) throw new Error("boom access_token=SECRET123")
        return { data: [{ id: "p1", timestamp: T0.toISOString() }] }
      },
      async listConversation() {
        return { data: conv([{ id: "z", username: "maria" }]) }
      },
    }
    const logs: string[] = []
    await pollThreadsReplies({ db, encKey: KEY, client, now: () => T0, log: (_m, d) => logs.push(JSON.stringify(d)) })
    expect(logs.join()).not.toContain("SECRET123")
    expect((await db.query(`select 1 from threads_replies`)).length).toBe(1) // the second account still got its replies
  })

  it("replies stay in their own account", async () => {
    await setSwitch(db, actor, other, "automation", true)
    const f = fakeClient({ p1: conv([{ id: "a", username: "maria" }]) })
    await pollThreadsReplies({ db, encKey: KEY, client: f.client, now: () => T0 })
    const a = await rows(th)
    const b = await rows(other)
    expect(a.length + b.length).toBe(2)
    expect(a.every((x: any) => x.ig_account_id === th)).toBe(true) // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await rows(thOld)).toHaveLength(0)
    expect(await rows(ig)).toHaveLength(0)
  })

  it("webhook: both payload shapes, found by the Threads user id, own replies and other accounts ignored", async () => {
    const flat = { app_id: "1", topic: "moderate", target_id: "th-1", time: 1, values: { field: "replies", value: { id: "w1", username: "maria", text: "oi", permalink: "https://t/x", timestamp: "2026-12-10T12:00:00+0000", replied_to: { id: "p1" }, root_post: { id: "p1", owner_id: "th-1", username: "rick" } } } }
    const wrapped = { object: "threads", entry: [{ id: "th-1", changes: [{ field: "replies", value: { id: "w2", username: "joao", text: "eu", root_post: { id: "p1" } } }, { field: "replies", value: { id: "w3", username: "rick", text: "meu", root_post: { id: "p1" } } }] }] }
    expect(threadsWebhookItems(flat)).toHaveLength(1)
    expect(threadsWebhookItems(wrapped)).toHaveLength(2)
    expect(await ingestThreadsWebhook(db, flat)).toEqual({ items: 1, stored: 1 })
    expect(await ingestThreadsWebhook(db, wrapped)).toEqual({ items: 2, stored: 1 }) // our own reply is not stored
    expect(await ingestThreadsWebhook(db, flat)).toEqual({ items: 1, stored: 0 }) // Meta retries: once
    const r = await rows(th)
    expect(r.map((x: any) => x.reply_id)).toEqual(["w1", "w2"]) // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(r[0].source).toBe("webhook")
    expect(await ingestThreadsWebhook(db, { ...flat, target_id: "unknown" })).toEqual({ items: 1, stored: 0 })
    await setSwitch(db, actor, th, "automation", false)
    expect(await ingestThreadsWebhook(db, { ...flat, values: { ...flat.values, value: { ...flat.values.value, id: "w9" } } })).toEqual({ items: 1, stored: 0 })
  })

  it("fromApiReply drops our own and hidden replies", () => {
    expect(fromApiReply("p", { id: "1", is_reply: true, username: "a" })).toMatchObject({ replyId: "1", rootPostId: "p" })
    expect(fromApiReply("p", { id: "2", is_reply: true, is_reply_owned_by_me: true })).toBeNull()
    expect(fromApiReply("p", { id: "3", is_reply: true, hide_status: "HIDDEN" })).toBeNull()
  })

  it("the missing reply permissions are reported apart from publishing", () => {
    expect(threadsLacksReplyScopes(["threads_basic", "threads_content_publish"])).toBe(true)
    expect(threadsLacksReplyScopes(THREADS_SCOPES)).toBe(false)
  })

  describe("coordinator API", () => {
    let deps: CoordinatorDeps
    beforeEach(() => {
      deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    })
    const call = (path: string, auth = `Bearer ${SECRET}`) => handleCoordinator(deps, { method: "GET", path: path.split("/").filter(Boolean), query: new URLSearchParams(), body: undefined, authorization: auth })
    it("lists the replies of one Threads account only, and refuses other kinds and other users", async () => {
      await pollThreadsReplies({ db, encKey: KEY, client: fakeClient({ p1: conv([{ id: "a", username: "maria", text: "quero" }]) }).client, now: () => T0 })
      const r = await call(`/accounts/${th}/threads/replies`)
      expect(r.status).toBe(200)
      const body = r.body as any // eslint-disable-line @typescript-eslint/no-explicit-any
      expect(body.replies).toHaveLength(1)
      expect(body.replies[0]).toMatchObject({ replyId: "a", username: "maria", status: "new", postId: "p1" })
      expect(JSON.stringify(body)).not.toMatch(/token/i)
      expect((await call(`/accounts/${ig}/threads/replies`)).status).toBe(422)
      expect([403, 404]).toContain((await call(`/accounts/${other}/threads/replies`)).status)
    })
  })
})
