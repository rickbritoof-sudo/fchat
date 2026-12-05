import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"
import { publishGate, setSwitch, getSwitches } from "./switches"
import { createDraft } from "./posts-write"
import { adGate } from "./switches"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"
const JPG = "https://cdn.example.com/a.jpg"
const MP4 = "https://cdn.example.com/v.mp4"

describe("posts panel, phase 2 (draft, approval, switches)", () => {
  let db: Db
  let userId: string
  let accA: string
  let accB: string
  let deps: CoordinatorDeps
  let readKey: string

  const account = async (ig: string, name: string) =>
    (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $3, $4, now() + interval '60 days') returning id`, [userId, ig, name, encrypt("tok", KEY)]))[0].id

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), now: () => new Date("2026-12-05T12:00:00Z") }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    accA = await account("ig-a", "rick.10x")
    accB = await account("ig-b", "sares")
    const k = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    readKey = k.value
  })

  const call = (method: string, path: string, body?: unknown, auth: string | null = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const draft = async (acc = accA, extra: Record<string, unknown> = {}) => b(await call("POST", `/accounts/${acc}/posts`, { type: "image", mediaUrls: [JPG], caption: "Oi", ...extra })).post.id as string
  const count = async () => (await db.query<{ n: number }>(`select count(*)::int n from social_posts`))[0].n
  const audits = async () => (await db.query<{ action: string; key_name: string; confirmed_by_owner: boolean }>(`select action, key_name, confirmed_by_owner from coordinator_audit order by created_at`))

  it("creates a draft (never published), by the coordinator, and audits it", async () => {
    const r = await call("POST", `/accounts/${accA}/posts`, { type: "reel", mediaUrls: [MP4], caption: "Legenda", hashtags: ["odonto", "#sares"], firstComment: "Link na bio" })
    expect(r.status).toBe(200)
    expect(b(r).post).toMatchObject({ status: "draft", type: "reel", hashtags: "#odonto #sares", firstComment: "Link na bio", createdBy: "coordinator", approvedAt: null, mediaId: null })
    expect((await audits()).map((a) => a.action)).toEqual(["post.create"])
  })

  it("invalid drafts are 422 and nothing is saved", async () => {
    const bad = (body: Record<string, unknown>) => call("POST", `/accounts/${accA}/posts`, body)
    expect((await bad({ type: "image", mediaUrls: [] })).status).toBe(422)
    expect((await bad({ type: "image" })).status).toBe(422)
    expect((await bad({ type: "image", mediaUrls: ["http://cdn.example.com/a.jpg"] })).status).toBe(422)
    expect((await bad({ type: "image", mediaUrls: ["https://localhost/a.jpg"] })).status).toBe(422)
    expect((await bad({ type: "image", mediaUrls: ["https://cdn.example.com/a.png"] })).status).toBe(422)
    expect((await bad({ type: "reel", mediaUrls: [JPG] })).status).toBe(422)
    expect((await bad({ type: "image", mediaUrls: [JPG, JPG] })).status).toBe(422)
    expect((await bad({ type: "carousel", mediaUrls: [JPG] })).status).toBe(422)
    expect((await bad({ type: "carousel", mediaUrls: Array(11).fill(JPG) })).status).toBe(422)
    expect((await bad({ type: "image", mediaUrls: [JPG], caption: "x".repeat(2201) })).status).toBe(422)
    expect((await bad({ type: "image", mediaUrls: [JPG], hashtags: "#a b!c" })).status).toBe(422)
    expect((await bad({ type: "image", mediaUrls: [JPG], hashtags: Array.from({ length: 31 }, (_, i) => `t${i}`) })).status).toBe(422)
    expect((await bad({ type: "image", mediaUrls: [JPG], scheduledAt: "2026-12-01T10:00:00Z" })).status).toBe(422)
    expect((await bad({ type: "nope", mediaUrls: [JPG] })).status).toBe(422)
    expect(await count()).toBe(0)
    expect((await call("POST", `/accounts/${accA}/posts`, { type: "carousel", mediaUrls: [JPG, MP4], scheduledAt: "2026-12-10T15:00:00-03:00" })).status).toBe(200)
  })

  it("a read key cannot write, no key is 503", async () => {
    expect((await call("POST", `/accounts/${accA}/posts`, { type: "image", mediaUrls: [JPG] }, `Bearer ${readKey}`)).status).toBe(403)
    expect((await call("PATCH", `/accounts/${accA}/switches`, { module: "posts", enabled: true, confirmedByOwner: true }, `Bearer ${readKey}`)).status).toBe(403)
    const id = await draft()
    expect((await call("POST", `/accounts/${accA}/posts/${id}/approve`, { confirmedByOwner: true }, `Bearer ${readKey}`)).status).toBe(403)
    expect((await call("DELETE", `/accounts/${accA}/posts/${id}`, undefined, `Bearer ${readKey}`)).status).toBe(403)
    deps.secret = undefined
    await db.query(`update coordinator_keys set revoked_at = now()`)
    expect((await call("POST", `/accounts/${accA}/posts`, {}, null)).status).toBe(503)
  })

  it("approve needs confirmedByOwner, moves draft to approved once, audits, does not publish", async () => {
    const id = await draft()
    expect((await call("POST", `/accounts/${accA}/posts/${id}/approve`, {})).status).toBe(422)
    expect((await call("POST", `/accounts/${accA}/posts/${id}/approve`, { confirmedByOwner: false })).status).toBe(422)
    const r = await call("POST", `/accounts/${accA}/posts/${id}/approve`, { confirmedByOwner: true })
    expect(b(r).post).toMatchObject({ status: "approved", approvedBy: "env", mediaId: null, publishedAt: null })
    expect(b(r).post.approvedAt).toBeTruthy()
    expect((await call("POST", `/accounts/${accA}/posts/${id}/approve`, { confirmedByOwner: true })).status).toBe(409)
    expect(await audits()).toMatchObject([{ action: "post.create" }, { action: "post.approve", confirmed_by_owner: true }])
  })

  it("a post of another account is 404 for approve, delete and detail", async () => {
    const other = await draft(accB)
    expect((await call("POST", `/accounts/${accA}/posts/${other}/approve`, { confirmedByOwner: true })).status).toBe(404)
    expect((await call("DELETE", `/accounts/${accA}/posts/${other}`)).status).toBe(404)
    expect((await call("GET", `/accounts/${accA}/posts/${other}`)).status).toBe(404)
    expect(await count()).toBe(1)
  })

  it("delete: draft and approved go, a published one never does", async () => {
    const d1 = await draft()
    expect((await call("DELETE", `/accounts/${accA}/posts/${d1}`)).status).toBe(200)
    const pub = await draft()
    await db.query(`update social_posts set status = 'published', media_id = 'm1' where id = $1`, [pub])
    const r = await call("DELETE", `/accounts/${accA}/posts/${pub}`)
    expect(r.status).toBe(422)
    expect(await count()).toBe(1)
    expect((await audits()).map((a) => a.action)).toContain("post.delete")
  })

  it("switches: defaults are never assumed (posts and publishing off), changing needs the owner's yes", async () => {
    const r = b(await call("GET", `/accounts/${accA}/switches`))
    expect(r.switches).toEqual({ automation: true, posts: false, ads: true, publishing: false, like_comments: false })
    expect(r.explicit).toEqual({ automation: false, posts: false, ads: false, publishing: false, like_comments: false })
    expect((await call("PATCH", `/accounts/${accA}/switches`, { module: "posts", enabled: true })).status).toBe(422)
    expect((await call("PATCH", `/accounts/${accA}/switches`, { module: "bogus", enabled: true, confirmedByOwner: true })).status).toBe(422)
    const on = b(await call("PATCH", `/accounts/${accA}/switches`, { module: "posts", enabled: true, confirmedByOwner: true }))
    expect(on.switches.posts).toBe(true)
    expect(on.explicit.posts).toBe(true)
    // the other account is untouched
    expect(b(await call("GET", `/accounts/${accB}/switches`)).switches.posts).toBe(false)
    expect((await audits()).find((a) => a.action === "switch.set")).toMatchObject({ confirmed_by_owner: true })
    expect((await call("GET", `/accounts/${accA}/switches`, undefined, `Bearer ${readKey}`)).status).toBe(200)
  })

  it("publish gate: publishing off blocks even an approved post; drafts are still allowed", async () => {
    const actor = { userId, keyId: null, keyName: "panel" }
    const id = await draft()
    await call("POST", `/accounts/${accA}/posts/${id}/approve`, { confirmedByOwner: true })
    expect((await publishGate(db, accA, "post"))?.code).toBe("publishing_disabled")
    expect(await draft()).toBeTruthy() // drafting with publishing off
    await setSwitch(db, actor, accA, "publishing", true)
    expect((await publishGate(db, accA, "post"))?.code).toBe("posts_disabled")
    await setSwitch(db, actor, accA, "posts", true)
    expect(await publishGate(db, accA, "post")).toBeNull()
    await setSwitch(db, actor, accA, "publishing", false)
    expect((await publishGate(db, accA, "post"))?.code).toBe("publishing_disabled")
    expect((await getSwitches(db, accB)).publishing.enabled).toBe(false)
  })

  it("the panel creates drafts as 'panel'", async () => {
    const r = await createDraft(db, { userId, keyId: null, keyName: "panel" }, accA, { type: "image", mediaUrls: [JPG] }, { createdBy: "panel" })
    expect(r.ok && r.post.createdBy).toBe("panel")
  })

  it("ads: module off blocks any ad action; spending also needs the master switch", async () => {
    const actor = { userId, keyId: null, keyName: "panel" }
    await db.query(`insert into meta_ad_accounts (id, user_id, name, ig_account_id) values ('act_1', $1, 'Conta', $2)`, [userId, accA])
    expect(await adGate(db, userId, "act_1", false)).toBeNull()
    expect((await adGate(db, userId, "act_1", true))?.code).toBe("publishing_disabled")
    await setSwitch(db, actor, accA, "publishing", true)
    expect(await adGate(db, userId, "act_1", true)).toBeNull()
    await setSwitch(db, actor, accA, "ads", false)
    expect((await adGate(db, userId, "act_1", false))?.code).toBe("ads_disabled")
    await db.query(`update meta_ad_accounts set ig_account_id = null`)
    expect(await adGate(db, userId, "act_1", true)).toBeNull() // linked to no account: no switches to read
  })
})
