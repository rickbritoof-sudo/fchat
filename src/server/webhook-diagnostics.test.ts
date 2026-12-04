import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { logWebhook } from "./webhook-log"
import { webhookDiagnostics } from "./webhook-diagnostics"

const KEY = randomBytes(32).toString("base64")
const APP_ID = "2067994320441244"

describe("webhook diagnostics", () => {
  let db: Db
  let userId: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    process.env.TOKEN_ENC_KEY = KEY
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@x.com', 'x') returning id`)
    userId = u.id
  })

  it("keeps deliveries, with bad signatures too, and no ids or text", async () => {
    await logWebhook(db, { signature: "bad", note: "body 120 bytes" })
    await logWebhook(db, {
      signature: "ok:instagram",
      object: "instagram",
      items: [{ dedupe_key: "comment:123456", ig_user_id: "1784", field: "comments", payload: { text: "AGENTE" } }],
      inserted: 1,
    })
    const d = await webhookDiagnostics(db, userId, { encKey: KEY })
    expect(d.recent_deliveries).toHaveLength(2)
    expect(d.deliveries_last_24h.map((x) => x.signature).sort()).toEqual(["bad", "ok:instagram"])
    const text = JSON.stringify(d)
    expect(text).not.toContain("AGENTE")
    expect(text).not.toContain("123456")
  })

  it("an empty app id in the subscription is not read as another app", async () => {
    await db.query(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, webhooks_subscribed)
       values ($1, '1784', 'rick.10x', $2, now() + interval '50 days', 'instagram_fb', true)`,
      [userId, encrypt("T", KEY)],
    )
    process.env.IG_APP_ID = APP_ID
    process.env.IG_APP_SECRET = "s".repeat(32)
    try {
      const fetchImpl = (async (input: URL | string) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith("/debug_token")) return new Response(JSON.stringify({ data: { app_id: APP_ID, is_valid: true } }))
        return new Response(JSON.stringify({ data: [{ subscribed_fields: ["comments", "messages", "messaging_postbacks"] }] }))
      }) as unknown as typeof fetch
      const live = (await webhookDiagnostics(db, userId, { live: true, encKey: KEY, fetchImpl })).accounts[0].live!
      expect(live.token_app_matches).toBe(true)
      expect(live.subscription_has_current_app).toBe(true)
      expect(live.subscribed_fields).toContain("comments")
    } finally {
      delete process.env.IG_APP_ID
      delete process.env.IG_APP_SECRET
    }
  })

  it("live check shows when the token belongs to another app and nothing is subscribed", async () => {
    await db.query(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at, platform, webhooks_subscribed)
       values ($1, '1784', 'rick.10x', $2, now() + interval '50 days', 'instagram_fb', true)`,
      [userId, encrypt("SECRET-TOKEN", KEY)],
    )
    process.env.IG_APP_ID = APP_ID
    process.env.IG_APP_SECRET = "s".repeat(32)
    try {
      const fetchImpl = (async (input: URL | string) => {
        const url = new URL(String(input))
        if (url.pathname.endsWith("/debug_token")) return new Response(JSON.stringify({ data: { app_id: "3184465285098132", is_valid: true, scopes: ["instagram_basic"] } }))
        return new Response(JSON.stringify({ data: [] }))
      }) as unknown as typeof fetch
      const d = await webhookDiagnostics(db, userId, { live: true, encKey: KEY, fetchImpl })
      const live = d.accounts[0].live!
      expect(live.token_app_id).toBe("3184465285098132")
      expect(live.token_app_matches).toBe(false)
      expect(live.subscription_has_current_app).toBe(false)
      expect(JSON.stringify(d)).not.toContain("SECRET-TOKEN")
    } finally {
      delete process.env.IG_APP_ID
      delete process.env.IG_APP_SECRET
    }
  })
})
