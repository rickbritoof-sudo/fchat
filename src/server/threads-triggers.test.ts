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
import { THREADS_SCOPES } from "./threads"
import { storeReply } from "./threads-replies"
import { REPLIES_PER_HOUR, runThreadsTriggers, triggerMatches } from "./threads-triggers"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const T0 = new Date("2026-12-10T12:00:00Z")
const LINK = "Oi! Aqui está o link: https://sares.com.br/curso"

describe("Threads keyword triggers (phase 6b)", () => {
  let db: Db
  let userId: string
  let th: string
  let th2: string
  let thNoScope: string
  let ig: string
  let other: string
  let calls: string[]
  let failFor: string | null
  let deps: CoordinatorDeps
  let readKey: string
  const actor = { userId: "", keyId: null, keyName: "panel" }

  const account = async (uid: string, id: string, username: string, platform: string, scopes: string[]) =>
    (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, scopes) values ($1, $2, $3, $4, now() + interval '60 days', $5, $6) returning id`, [uid, id, username, encrypt("tok", KEY), platform, scopes]))[0].id

  const pub: InstagramPublisher = {
    async createContainer(_t, u, f) {
      calls.push(`container:${u}:${f.reply_to_id}:${f.text}`)
      if (failFor && f.reply_to_id === failFor) throw new IgError("Reply failed access_token=SECRET123", 400, 100)
      return { id: `c-${f.reply_to_id}` }
    },
    async containerStatus() {
      return { status_code: "FINISHED" }
    },
    async publish(_t, u, id) {
      calls.push(`publish:${u}:${id}`)
      return { id: `pub-${id}` }
    },
    async permalink() {
      return null
    },
    async comment() {
      return { id: "x" }
    },
    async quota() {
      return null
    },
  }

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    calls = []
    failFor = null
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    const [{ id: u2 }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('outra@x.com', 'x') returning id`)
    actor.userId = userId
    th = await account(userId, "th-1", "rick", "threads", THREADS_SCOPES)
    th2 = await account(userId, "th-2", "segunda", "threads", THREADS_SCOPES)
    thNoScope = await account(userId, "th-3", "antiga", "threads", ["threads_basic", "threads_content_publish"])
    ig = await account(userId, "ig-1", "sares", "instagram_fb", [])
    other = await account(u2, "th-9", "outra", "threads", THREADS_SCOPES)
    for (const a of [th, th2, thNoScope, other]) await setSwitch(db, actor, a, "automation", true)
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    const k = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    readKey = k.value
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) => handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const create = async (acc = th, extra: Record<string, unknown> = {}) => {
    const r = await call("POST", `/accounts/${acc}/threads/triggers`, { name: "Curso", keywordsInclude: ["link", "quero"], replyText: LINK, ...extra })
    expect(r.status).toBe(200)
    return b(r).trigger.id as string
  }
  const approve = (acc: string, id: string) => call("POST", `/accounts/${acc}/threads/triggers/${id}/approve`, { confirmedByOwner: true })
  const reply = async (acc: string, replyId: string, username: string, text: string, post = "p1", at = T0) => {
    const ok = await storeReply(db, { id: acc, username: `own-${acc}` }, { replyId, rootPostId: post, username, text, at }, "poll")
    await db.query(`update threads_replies set created_at = $2 where reply_id = $1`, [replyId, at]) // the test clock, not the real one
    return ok
  }
  const run = (now = T0) => runThreadsTriggers({ db, encKey: KEY, publisher: pub, now: () => now, sleep: async () => {}, waitMs: 0 })
  const status = async (replyId: string) => (await db.query<any>(`select * from threads_replies where reply_id = $1`, [replyId]))[0] // eslint-disable-line @typescript-eslint/no-explicit-any

  it("a trigger is born off; only the owner's yes turns it on; editing takes the approval away", async () => {
    const id = await create()
    const list = b(await call("GET", `/accounts/${th}/threads/triggers`))
    expect(list.delivery).toBe("public_reply")
    expect(list.triggers[0]).toMatchObject({ active: false, approvedAt: null, delivery: "public_reply" })
    const noYes = await call("POST", `/accounts/${th}/threads/triggers/${id}/approve`, {})
    expect(noYes.status).toBe(422)
    expect(b(noYes).error.code).toBe("owner_confirmation_required")
    expect((await approve(th, id)).status).toBe(200)
    expect(b(await call("GET", `/accounts/${th}/threads/triggers/${id}`)).trigger).toMatchObject({ active: true })
    expect(b(await call("GET", `/accounts/${th}/threads/triggers/${id}`)).trigger.approvedBy).toBeTruthy()
    const edited = await call("PATCH", `/accounts/${th}/threads/triggers/${id}`, { replyText: "Novo texto https://x.com" })
    expect(b(edited).trigger).toMatchObject({ active: false, approvedAt: null, replyText: "Novo texto https://x.com" })
    expect((await call("POST", `/accounts/${th}/threads/triggers/${id}/disable`, {})).status).toBe(200)
    expect((await call("DELETE", `/accounts/${th}/threads/triggers/${id}`)).status).toBe(200)
    const actions = (await db.query<{ action: string }>(`select action from coordinator_audit order by created_at`)).map((a) => a.action)
    expect(actions).toEqual(expect.arrayContaining(["threads_trigger.create", "threads_trigger.approve", "threads_trigger.update", "threads_trigger.disable", "threads_trigger.delete"]))
  })

  it("validation: keyword required, 500 characters, scope specific needs posts; other kinds and other users are refused; read-only key 403", async () => {
    expect((await call("POST", `/accounts/${th}/threads/triggers`, { name: "x", replyText: "oi" })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/threads/triggers`, { name: "x", keywordsInclude: ["a"], replyText: "x".repeat(501) })).status).toBe(422)
    expect((await call("POST", `/accounts/${th}/threads/triggers`, { name: "x", keywordsInclude: ["a"], replyText: "oi", postScope: "specific" })).status).toBe(422)
    expect((await call("POST", `/accounts/${ig}/threads/triggers`, { name: "x", keywordsInclude: ["a"], replyText: "oi" })).status).toBe(422)
    expect([403, 404]).toContain((await call("POST", `/accounts/${other}/threads/triggers`, { name: "x", keywordsInclude: ["a"], replyText: "oi" })).status)
    const id = await create()
    for (const [m, p, body] of [["POST", `/accounts/${th}/threads/triggers`, { name: "x", keywordsInclude: ["a"], replyText: "oi" }], ["POST", `/accounts/${th}/threads/triggers/${id}/approve`, { confirmedByOwner: true }], ["PATCH", `/accounts/${th}/threads/triggers/${id}`, { name: "y" }], ["DELETE", `/accounts/${th}/threads/triggers/${id}`, undefined]] as const) {
      expect((await call(m, p, body, `Bearer ${readKey}`)).status).toBe(403)
    }
    expect((await call("GET", `/accounts/${th}/threads/triggers`, undefined, `Bearer ${readKey}`)).status).toBe(200)
  })

  it("matching: whole words, excluded word wins, specific posts only", () => {
    const t = { keywords_include: ["link", "quero"], keywords_exclude: ["spam"], post_scope: "all" as const, media_ids: [] as string[] }
    expect(triggerMatches(t, "Me manda o LINK!", "p")).toBe(true)
    expect(triggerMatches(t, "linkedin", "p")).toBe(false)
    expect(triggerMatches(t, "quero spam", "p")).toBe(false)
    expect(triggerMatches({ ...t, post_scope: "specific", media_ids: ["p1"] }, "quero", "p2")).toBe(false)
    expect(triggerMatches({ ...t, post_scope: "specific", media_ids: ["p1"] }, "quero", "p1")).toBe(true)
  })

  it("an approved trigger answers a matching reply in public, once, and records it", async () => {
    const id = await create()
    await approve(th, id)
    await reply(th, "r1", "maria", "quero o link!")
    expect(await run()).toBe(1)
    expect(calls).toEqual([`container:th-1:r1:${LINK}`, "publish:th-1:c-r1"])
    expect(await status("r1")).toMatchObject({ status: "replied", trigger_id: id, public_reply_id: "pub-c-r1", error: null })
    expect(await run()).toBe(0) // not twice
  })

  it("nothing is sent without approval, with the switch off, or without the reply permissions", async () => {
    const id = await create()
    await reply(th, "r1", "maria", "quero")
    expect(await run()).toBe(0) // not approved
    await approve(th, id)
    await setSwitch(db, actor, th, "automation", false)
    expect(await run()).toBe(0) // switch off
    expect((await status("r1")).status).toBe("new") // waits, never lost
    await setSwitch(db, actor, th, "automation", true)
    await call("POST", `/accounts/${th}/threads/triggers/${id}/disable`, {})
    expect(await run()).toBe(0) // turned off again
    // an account connected before the reply permissions never answers, even with an active trigger
    const old = await create(thNoScope)
    await approve(thNoScope, old)
    await reply(thNoScope, "o1", "joao", "quero")
    expect(await run()).toBe(0)
    expect(calls).toEqual([])
  })

  it("no match, excluded word and own-account reply are ignored, not answered", async () => {
    const id = await create(th, { keywordsExclude: ["spam"] })
    await approve(th, id)
    await reply(th, "r1", "maria", "bom dia")
    await reply(th, "r2", "joao", "quero spam")
    await reply(th, "r3", "own-" + th, "quero") // the account itself: never stored
    expect(await run()).toBe(0)
    expect((await status("r1")).status).toBe("ignored")
    expect((await status("r2")).status).toBe("ignored")
    expect(await status("r3")).toBeUndefined()
    expect(calls).toEqual([])
  })

  it("one public answer per person per post; another post is answered", async () => {
    const id = await create()
    await approve(th, id)
    await reply(th, "r1", "maria", "quero", "p1")
    await reply(th, "r2", "Maria", "quero de novo", "p1", new Date(T0.getTime() + 1000))
    await reply(th, "r3", "maria", "quero", "p2")
    expect(await run()).toBe(2)
    expect((await status("r2")).status).toBe("ignored")
    expect((await status("r2")).error).toContain("already answered")
    expect(calls.filter((c) => c.startsWith("publish:"))).toHaveLength(2)
  })

  it("a failure keeps the reply as failed with the reason (no token) and the others still go out", async () => {
    const id = await create()
    await approve(th, id)
    failFor = "r1"
    await reply(th, "r1", "maria", "quero")
    await reply(th, "r2", "joao", "quero")
    expect(await run()).toBe(1)
    const f = await status("r1")
    expect(f.status).toBe("failed")
    expect(f.error).not.toContain("SECRET123")
    expect((await status("r2")).status).toBe("replied")
  })

  it("old replies are not answered late, and the hourly cap holds the rest for the next cycle", async () => {
    const id = await create()
    await approve(th, id)
    await reply(th, "old", "ana", "quero")
    await db.query(`update threads_replies set created_at = $1 where reply_id = 'old'`, [new Date(T0.getTime() - 25 * 3600_000)])
    expect(await run()).toBe(0)
    expect((await status("old")).status).toBe("new")
    await db.query(`delete from threads_replies`)
    for (let i = 0; i < REPLIES_PER_HOUR; i++) await db.query(`insert into threads_replies (ig_account_id, reply_id, root_post_id, username, text, status, answered_at) values ($1, $2, 'p0', $3, 'x', 'replied', $4)`, [th, `done${i}`, `u${i}`, T0])
    await reply(th, "late", "zé", "quero")
    expect(await run()).toBe(0)
    expect((await status("late")).status).toBe("new")
    expect(await run(new Date(T0.getTime() + 61 * 60_000))).toBe(1) // an hour later it goes out
  })

  it("accounts never answer each other's replies", async () => {
    const id = await create(th)
    await approve(th, id)
    await reply(th2, "r1", "maria", "quero") // under the OTHER account of the same owner
    await reply(other, "r2", "joao", "quero") // another user's account
    expect(await run()).toBe(0)
    expect(calls).toEqual([])
    expect((await status("r1")).status).toBe("new")
  })

  it("lists and reads stay inside the account", async () => {
    await create(th)
    expect(b(await call("GET", `/accounts/${th2}/threads/triggers`)).triggers).toEqual([])
    const id = await create(th)
    expect((await call("GET", `/accounts/${th2}/threads/triggers/${id}`)).status).toBe(404)
  })
})
