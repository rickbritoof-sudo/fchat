import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { decrypt } from "./crypto"
import { connectInstagramUnified } from "./connect-instagram-fb"
import { clientFor, webhookFieldsFor } from "./channels"
import { httpInstagramFb } from "./instagram-fb"

const KEY = randomBytes(32).toString("base64")
const APP = { appId: "3184465285098132", appSecret: "s".repeat(32) }

type Call = { url: URL; method: string; body?: unknown }

/** A Meta that answers the unified-login calls and remembers what it was asked. */
function fakeMeta(opts: { codeOk?: boolean; pages?: unknown[]; assigned?: unknown[]; subscribeFails?: boolean; nothingSticks?: boolean; noComments?: boolean } = {}) {
  const calls: Call[] = []
  const impl = (async (input: URL | string, init?: RequestInit) => {
    const url = new URL(String(input))
    calls.push({ url, method: init?.method ?? "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined })
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status })
    if (url.pathname.endsWith("/oauth/access_token")) {
      if (url.searchParams.get("grant_type") === "fb_exchange_token") return json({ access_token: "LONG-USER" })
      return opts.codeOk === false ? json({ error: { message: "bad code", code: 100 } }, 400) : json({ access_token: "SHORT-USER" })
    }
    if (url.pathname.endsWith("/me/accounts"))
      return json({
        data: opts.pages ?? [
          { id: "P1", access_token: "PAGE-TOKEN", instagram_business_account: { id: "17841400000000001", username: "clinicasares", profile_picture_url: "https://x/y.jpg" } },
          { id: "P2", access_token: "OTHER", name: "Page without Instagram" },
        ],
      })
    if (url.pathname.endsWith("/me/assigned_instagram_accounts"))
      return json({ data: opts.assigned ?? [] })
    if (url.pathname.endsWith("/subscribed_apps") && (init?.method ?? "GET") === "GET")
      return json({ data: opts.nothingSticks ? [] : [{ id: APP.appId, subscribed_fields: opts.noComments ? ["messages", "messaging_postbacks"] : ["comments", "messages", "messaging_postbacks"] }] })
    if (url.pathname.endsWith("/subscribed_apps"))
      return opts.subscribeFails ? json({ error: { message: "no", code: 200 } }, 400) : json({ success: true })
    return json({})
  }) as unknown as typeof fetch
  return { impl, calls }
}

async function user(db: Db) {
  const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@x.com', 'x') returning id`)
  return u.id
}

describe("Instagram unified login", () => {
  let db: Db
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
  })

  const run = (meta: ReturnType<typeof fakeMeta>, userId: string) =>
    connectInstagramUnified({
      db,
      userId,
      app: APP,
      code: "CODE",
      redirectUri: "https://fchat-gilt.vercel.app/api/instagram/callback",
      apiVersion: "v23.0",
      encKey: KEY,
      fetchImpl: meta.impl,
    })

  it("turns the code into a Page token and stores the Instagram account linked to it", async () => {
    const meta = fakeMeta()
    const uid = await user(db)
    const r = await run(meta, uid)
    expect(r).toEqual({ ok: true, accounts: ["clinicasares"], subscribed: 1 })

    // the code goes to Facebook's token endpoint with the same redirect_uri
    const exchange = meta.calls[0].url
    expect(exchange.host).toBe("graph.facebook.com")
    expect(exchange.searchParams.get("code")).toBe("CODE")
    expect(exchange.searchParams.get("redirect_uri")).toBe("https://fchat-gilt.vercel.app/api/instagram/callback")

    const [acc] = await db.query<{ ig_user_id: string; username: string; platform: string; access_token_enc: Uint8Array; webhooks_subscribed: boolean }>(
      `select ig_user_id, username, platform, access_token_enc, webhooks_subscribed from ig_accounts`,
    )
    expect(acc).toMatchObject({ ig_user_id: "17841400000000001", username: "clinicasares", platform: "instagram_fb", webhooks_subscribed: true })
    expect(decrypt(acc.access_token_enc, KEY)).toBe("PAGE-TOKEN")

    // the Page is subscribed to Instagram messages
    const sub = meta.calls.find((c) => c.url.pathname.endsWith("/subscribed_apps") && c.method === "POST")!
    expect(sub.method).toBe("POST")
    expect(sub.url.searchParams.get("subscribed_fields")).toBe("comments,messages,messaging_postbacks")
    expect(sub.url.searchParams.get("access_token")).toBe("PAGE-TOKEN")
  })

  it("reconnecting the same account updates it instead of duplicating", async () => {
    const uid = await user(db)
    await run(fakeMeta(), uid)
    await run(fakeMeta(), uid)
    const rows = await db.query(`select id from ig_accounts`)
    expect(rows).toHaveLength(1)
  })

  it("reports a code that Facebook refuses", async () => {
    const r = await run(fakeMeta({ codeOk: false }), await user(db))
    expect(r).toEqual({ ok: false, error: "exchange" })
    expect(await db.query(`select id from ig_accounts`)).toHaveLength(0)
  })

  it("reports when no Page has an Instagram account linked", async () => {
    const r = await run(fakeMeta({ pages: [{ id: "P2", access_token: "x" }] }), await user(db))
    expect(r).toEqual({ ok: false, error: "noaccount" })
  })

  it("connects an Instagram account shared through a business portfolio (no Page)", async () => {
    const meta = fakeMeta({ pages: [], assigned: [{ id: "17841499999999999", username: "rick.10x" }] })
    const r = await run(meta, await user(db))
    expect(r).toEqual({ ok: true, accounts: ["rick.10x"], subscribed: 1 })
    const [acc] = await db.query<{ ig_user_id: string; access_token_enc: Uint8Array }>(`select ig_user_id, access_token_enc from ig_accounts`)
    expect(acc.ig_user_id).toBe("17841499999999999")
    // the account is reached with the user token and subscribed by its own id
    expect(decrypt(acc.access_token_enc, KEY)).toBe("LONG-USER")
    const sub = meta.calls.find((c) => c.url.pathname.endsWith("/subscribed_apps") && c.method === "POST")!
    expect(sub.url.pathname).toBe("/v23.0/17841499999999999/subscribed_apps")
  })

  it("keeps the account but does not mark webhooks when the subscription fails", async () => {
    const r = await run(fakeMeta({ subscribeFails: true }), await user(db))
    expect(r).toMatchObject({ ok: true, subscribed: 0 })
    const [a] = await db.query<{ webhooks_subscribed: boolean }>(`select webhooks_subscribed from ig_accounts`)
    expect(a.webhooks_subscribed).toBe(false)
  })

  it("does not trust a success that Meta does not keep: the subscription is read back", async () => {
    const r = await run(fakeMeta({ nothingSticks: true }), await user(db))
    expect(r).toMatchObject({ ok: true, subscribed: 0 })
    const [a] = await db.query<{ webhooks_subscribed: boolean }>(`select webhooks_subscribed from ig_accounts`)
    expect(a.webhooks_subscribed).toBe(false)
  })

  it("is not subscribed when Meta keeps messages but drops comments", async () => {
    const r = await run(fakeMeta({ noComments: true }), await user(db))
    expect(r).toMatchObject({ ok: true, subscribed: 0 })
  })

  it("sends and subscribes as the Page, with the Page token", async () => {
    const meta = fakeMeta()
    const c = httpInstagramFb("v23.0", meta.impl)
    await c.sendMessage("PAGE-TOKEN", "17841400000000001", { comment_id: "C1" }, { text: "Oi" })
    const send = meta.calls[0]
    expect(send.url.pathname).toBe("/v23.0/17841400000000001/messages")
    expect(send.url.searchParams.get("access_token")).toBe("PAGE-TOKEN")
    expect(send.body).toEqual({ recipient: { comment_id: "C1" }, message: { text: "Oi" } })
    await c.replyToComment("PAGE-TOKEN", "C1", "Te mandei no direct")
    expect(meta.calls[1].url.pathname).toBe("/v23.0/C1/replies")
  })

  it("picks the right client and webhook fields for each account type", () => {
    expect(webhookFieldsFor("instagram_fb")).toEqual(["comments", "messages", "messaging_postbacks"])
    expect(webhookFieldsFor("instagram")).toContain("comments")
    expect(clientFor("instagram_fb")).not.toBe(clientFor("instagram"))
  })
})
