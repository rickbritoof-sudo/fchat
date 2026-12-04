import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"
import { previewCaption } from "./social-posts"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-abc"

describe("posts panel, phase 1 (reading)", () => {
  let db: Db
  let userId: string
  let accA: string
  let accB: string
  let deps: CoordinatorDeps

  const account = async (ig: string, name: string) =>
    (
      await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $3, $4, now() + interval '60 days') returning id`,
        [userId, ig, name, encrypt("tok", KEY)],
      )
    )[0].id
  const post = async (acc: string, caption: string, status = "draft", created = "2026-12-01T10:00:00Z") =>
    (
      await db.query<{ id: string }>(
        `insert into social_posts (user_id, ig_account_id, type, media_urls, caption, hashtags, status, created_at) values ($1, $2, 'image', $3::jsonb, $4, '#a', $5, $6) returning id`,
        [userId, acc, JSON.stringify(["https://cdn.x/a.jpg"]), caption, status, created],
      )
    )[0].id

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    accA = await account("ig-a", "rick.10x")
    accB = await account("ig-b", "sares")
  })

  const call = (path: string, query = "", auth: string | null = `Bearer ${SECRET}`, method = "GET") =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(query), body: undefined, authorization: auth })
  const body = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any

  it("lists only the posts of that account, filtered by status", async () => {
    await post(accA, "A rascunho")
    await post(accA, "A publicado", "published", "2026-12-02T10:00:00Z")
    await post(accB, "B rascunho")
    const all = body(await call(`/accounts/${accA}/posts`))
    expect(all.posts.map((p: { caption: string }) => p.caption)).toEqual(["A publicado", "A rascunho"])
    expect(body(await call(`/accounts/${accA}/posts`, "status=draft")).posts).toHaveLength(1)
    expect(body(await call(`/accounts/${accB}/posts`)).posts.map((p: { caption: string }) => p.caption)).toEqual(["B rascunho"])
    expect((await call(`/accounts/${accA}/posts`, "status=nope")).status).toBe(422)
  })

  it("pages by cursor and caps the limit", async () => {
    for (let i = 0; i < 3; i++) await post(accA, `p${i}`, "draft", `2026-12-0${i + 1}T10:00:00Z`)
    const first = body(await call(`/accounts/${accA}/posts`, "limit=2"))
    expect(first.posts.map((p: { caption: string }) => p.caption)).toEqual(["p2", "p1"])
    expect(first.next).toBeTruthy()
    const second = body(await call(`/accounts/${accA}/posts`, `limit=2&cursor=${first.next}`))
    expect(second.posts.map((p: { caption: string }) => p.caption)).toEqual(["p0"])
    expect(second.next).toBeNull()
    expect((await call(`/accounts/${accA}/posts`, "cursor=junk")).status).toBe(422)
  })

  it("detail: a post of another account is 404, own account returns preview and attempts", async () => {
    const mine = await post(accA, "minha")
    const other = await post(accB, "dela")
    expect((await call(`/accounts/${accA}/posts/${other}`)).status).toBe(404)
    expect((await call(`/accounts/${accA}/posts/not-a-uuid`)).status).toBe(404)
    await db.query(`insert into social_post_attempts (post_id, ok, error) values ($1, false, 'token expired')`, [mine])
    const r = body(await call(`/accounts/${accA}/posts/${mine}`))
    expect(r.post).toMatchObject({ id: mine, accountId: accA, status: "draft", preview: { caption: "minha\n\n#a" } })
    expect(r.post.attemptsLog).toMatchObject([{ ok: false, error: "token expired" }])
    expect(JSON.stringify(r)).not.toMatch(/access_token|container/)
  })

  it("someone else's installation account is 403 and an unknown one 404", async () => {
    const [o] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    const [x] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-x', 'x', $2, now()) returning id`,
      [o.id, encrypt("t", KEY)],
    )
    expect((await call(`/accounts/${x.id}/posts`)).status).toBe(403)
    expect((await call(`/accounts/00000000-0000-0000-0000-000000000000/posts`)).status).toBe(404)
  })

  it("auth: no key is 503, a wrong one 401, a read key reads", async () => {
    deps.secret = undefined
    expect((await call(`/accounts/${accA}/posts`, "", null)).status).toBe(503)
    const k = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!k.ok) throw new Error("key")
    expect((await call(`/accounts/${accA}/posts`, "", "Bearer wrong")).status).toBe(401)
    expect((await call(`/accounts/${accA}/posts`, "", `Bearer ${k.value}`)).status).toBe(200)
  })

  it("preview caption is caption then hashtags, nothing invented", () => {
    expect(previewCaption({ caption: " Oi ", hashtags: "" })).toBe("Oi")
    expect(previewCaption({ caption: "", hashtags: "" })).toBe("")
  })
})
