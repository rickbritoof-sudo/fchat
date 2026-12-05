import { randomBytes } from "node:crypto"
import { describe, expect, it } from "vitest"
import { openDb } from "./db"
import { decrypt } from "./crypto"
import { connectThreads } from "./connect-threads"
import { httpThreads, threadsAuthorizeUrl, threadsGaps, THREADS_SCOPES } from "./threads"

const KEY = randomBytes(32).toString("base64")

function fakeThreads(opts: { codeOk?: boolean; meFails?: boolean; userId?: string } = {}) {
  const calls: URL[] = []
  const impl = (async (input: URL | string) => {
    const url = new URL(String(input))
    calls.push(url)
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (url.pathname === "/oauth/access_token") return opts.codeOk === false ? json({ error_message: "bad code", error: "OAuthException" }, 400) : json({ access_token: "SHORT", user_id: opts.userId ?? "9001" })
    if (url.pathname === "/access_token") return json({ access_token: "LONG", expires_in: 5184000 })
    if (url.pathname === "/refresh_access_token") return json({ access_token: "LONG2", expires_in: 5184000 })
    if (url.pathname === "/v1.0/me") return opts.meFails ? json({ error: { message: "nope", code: 190 } }, 400) : json({ id: opts.userId ?? "9001", username: "rick.10x", threads_profile_picture_url: "https://x/p.jpg" })
    return json({})
  }) as unknown as typeof fetch
  return { impl, calls }
}

async function setup() {
  const db = await openDb({ pgliteDir: "memory://", url: "" })
  const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`).catch(async () => db.query<{ id: string }>(`select id from users limit 1`))
  return { db, userId: u.id }
}
const base = { appId: "123456789012", appSecret: "s".repeat(32), code: "CODE#_", redirectUri: "https://x/api/threads/callback", encKey: KEY }

describe("connect Threads", () => {
  it("builds the login URL with the publishing scopes and the state", () => {
    const u = new URL(threadsAuthorizeUrl("111", "https://x/cb", "STATE"))
    expect(u.host).toBe("threads.net")
    expect(u.searchParams.get("scope")).toBe("threads_basic,threads_content_publish,threads_read_replies,threads_manage_replies,threads_manage_insights")
    expect(u.searchParams.get("state")).toBe("STATE")
  })

  it("stores the profile as a threads account, token encrypted, no webhooks", async () => {
    const { db, userId } = await setup()
    const f = fakeThreads()
    const r = await connectThreads({ ...base, db, userId, client: httpThreads(f.impl) })
    expect(r).toEqual({ ok: true, username: "rick.10x" })
    const [a] = await db.query<{ platform: string; username: string; scopes: string[]; webhooks_subscribed: boolean; access_token_enc: Uint8Array; ig_user_id: string }>(
      `select platform, username, scopes, webhooks_subscribed, access_token_enc, ig_user_id from ig_accounts where platform = 'threads'`,
    )
    expect(a).toMatchObject({ platform: "threads", username: "rick.10x", webhooks_subscribed: false, ig_user_id: "9001", scopes: THREADS_SCOPES })
    expect(decrypt(a.access_token_enc, KEY)).toBe("LONG")
    expect(threadsGaps({ scopes: a.scopes, status: "ok" })).toEqual([])
  })

  it("reconnecting the same profile updates it instead of duplicating", async () => {
    const { db, userId } = await setup()
    await connectThreads({ ...base, db, userId, client: httpThreads(fakeThreads().impl) })
    await connectThreads({ ...base, db, userId, client: httpThreads(fakeThreads().impl) })
    expect(await db.query(`select 1 from ig_accounts where platform = 'threads'`)).toHaveLength(1)
  })

  it("a profile already held by another user is not taken over", async () => {
    const { db, userId } = await setup()
    await connectThreads({ ...base, db, userId, client: httpThreads(fakeThreads().impl) })
    const [other] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@b.c', 'x') returning id`)
    const r = await connectThreads({ ...base, db, userId: other.id, client: httpThreads(fakeThreads().impl) })
    expect(r).toEqual({ ok: false, error: "taken" })
  })

  it("failures write nothing and say which step failed", async () => {
    const { db, userId } = await setup()
    expect(await connectThreads({ ...base, db, userId, client: httpThreads(fakeThreads({ codeOk: false }).impl) })).toEqual({ ok: false, error: "exchange", step: "code", detail: "bad code" })
    expect(await connectThreads({ ...base, db, userId, client: httpThreads(fakeThreads({ meFails: true }).impl) })).toEqual({ ok: false, error: "profile", step: "profile", detail: "nope (código 190)" })
    expect(await db.query(`select 1 from ig_accounts where platform = 'threads'`)).toHaveLength(0)
  })

  it("the failure detail never carries the secret, the code or a token", async () => {
    const { db, userId } = await setup()
    const leaky = (async () => new Response(JSON.stringify({ error_message: `Invalid client_secret=${"s".repeat(32)} code=CODE access_token=THabc` }), { status: 400 })) as unknown as typeof fetch
    const r = await connectThreads({ ...base, db, userId, client: httpThreads(leaky) })
    expect(r.ok).toBe(false)
    const detail = r.ok ? "" : (r.detail ?? "")
    expect(detail).not.toContain("s".repeat(32))
    expect(detail).not.toContain("THabc")
    expect(detail).toContain("***")
  })

  it("shows what is missing without any token value", () => {
    expect(threadsGaps({ scopes: ["threads_basic"], status: "ok" })).toEqual(["publish_permission"])
    expect(threadsGaps({ scopes: THREADS_SCOPES, status: "expired" })).toEqual(["token_expired"])
  })

  it("renews the token", async () => {
    const r = await httpThreads(fakeThreads().impl).refreshToken("LONG")
    expect(r).toEqual({ access_token: "LONG2", expires_in: 5184000 })
  })
})
