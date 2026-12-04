import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { IgError, type IgMessage, type InstagramClient } from "./instagram"
import { createKey } from "./coordinator-keys"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-d"
const H = 3600_000

describe("coordinator API, phase D (sending)", () => {
  let db: Db
  let userId: string
  let accId: string
  let contactId: string
  let commentId: string
  let sent: { to: unknown; message: IgMessage }[]
  let replies: { commentId: string; text: string }[]
  let failNext: boolean
  let clock: number
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    sent = []
    replies = []
    failNext = false
    clock = Date.now()
    const ig = {
      async sendMessage(_t: string, _i: string, to: unknown, message: IgMessage) {
        if (failNext) throw new IgError("blocked by Meta", 400)
        sent.push({ to, message })
        return { message_id: `m${sent.length}` }
      },
      async replyToComment(_t: string, commentId: string, text: string) {
        replies.push({ commentId, text })
        return { id: `r${replies.length}` }
      },
    } as unknown as InstagramClient
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter(), now: () => new Date(clock), igFor: () => ig }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    ;[{ id: accId }] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
       values ($1, 'ig-1', 'rick.10x', $2, now() + interval '60 days') returning id`,
      [userId, encrypt("t", KEY)],
    )
    ;[{ id: contactId }] = await db.query<{ id: string }>(
      `insert into contacts (ig_account_id, igsid, username, last_inbound_at) values ($1, 'u1', 'ana', $2) returning id`,
      [accId, new Date(clock - 2 * H)],
    )
    ;[{ id: commentId }] = await db.query<{ id: string }>(
      `insert into comment_events (ig_account_id, comment_id, media_id, igsid, text, commented_at, contact_id)
       values ($1, 'c-meta-1', 'p1', 'u1', 'adorei', now(), $2) returning id`,
      [accId, contactId],
    )
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code
  const send = (body: unknown) => call("POST", `/contacts/${contactId}/send`, body)

  it("sends a DM only with the owner's yes, and logs it", async () => {
    expect(code(await send({ text: "Oi Ana! Conseguiu ver o material?" }))).toBe("owner_confirmation_required")
    expect(sent).toEqual([])
    const r = await send({ text: "Oi Ana! Conseguiu ver o material?", confirmedByOwner: true })
    expect(r.status).toBe(200)
    expect(b(r)).toMatchObject({ sent: true, contactId, accountId: accId, messageId: "m1" })
    expect(sent[0]).toEqual({ to: { id: "u1" }, message: { text: "Oi Ana! Conseguiu ver o material?" } })
    const [m] = await db.query<{ body: { via: string } }>(`select body from messages where contact_id = $1`, [contactId])
    expect(m.body.via).toBe("coordinator")
    const [a] = await db.query(`select action, confirmed_by_owner from coordinator_audit`)
    expect(a).toMatchObject({ action: "message.send", confirmed_by_owner: true })
  })

  it("only inside the 24 h window, and one message until the person writes again", async () => {
    clock += 23 * H
    expect(code(await send({ text: "Oi!", confirmedByOwner: true }))).toBe("window_closed")
    clock -= 23 * H
    expect((await send({ text: "Oi!", confirmedByOwner: true })).status).toBe(200)
    expect(code(await send({ text: "Oi de novo!", confirmedByOwner: true }))).toBe("already_sent")
    // the person answered: one more is allowed
    await db.query(`update contacts set last_inbound_at = $2 where id = $1`, [contactId, new Date(clock + 1000)])
    clock += 2000
    expect((await send({ text: "Que bom!", confirmedByOwner: true })).status).toBe(200)
    expect(sent).toHaveLength(2)
  })

  it("validates the text and refuses blocked contacts, other owners and read keys", async () => {
    expect(code(await send({ confirmedByOwner: true }))).toBe("validation")
    expect(code(await send({ text: "a".repeat(1001), confirmedByOwner: true }))).toBe("limit")
    expect(code(await send({ text: "Garantimos resultado sem dor", confirmedByOwner: true }))).toBe("forbidden_content")
    expect(code(await send({ text: "Oi", confirmedByOwner: true, to: "x" }))).toBe("validation")
    await db.query(`update contacts set blocked = true where id = $1`, [contactId])
    expect(code(await send({ text: "Oi", confirmedByOwner: true }))).toBe("contact_blocked")
    expect((await call("POST", `/contacts/00000000-0000-0000-0000-000000000000/send`, { text: "Oi", confirmedByOwner: true })).status).toBe(404)
    const k = await createKey(db, userId, { name: "Muse", scope: "read" })
    if (!k.ok) throw new Error("no key")
    expect(code(await call("POST", `/contacts/${contactId}/send`, { text: "Oi", confirmedByOwner: true }, `Bearer ${k.value}`))).toBe("read_only_key")
    expect(sent).toEqual([])
  })

  it("a Meta error is reported, stored and not counted as sent", async () => {
    failNext = true
    const r = await send({ text: "Oi!", confirmedByOwner: true })
    expect(r.status).toBe(502)
    expect(code(r)).toBe("meta_error")
    failNext = false
    expect((await send({ text: "Oi!", confirmedByOwner: true })).status).toBe(200)
  })

  it("replies once in public under a comment, with the owner's yes", async () => {
    const p = `/comments/${commentId}/reply`
    expect(code(await call("POST", p, { text: "Obrigada! 💛" }))).toBe("owner_confirmation_required")
    expect(code(await call("POST", p, { text: "a".repeat(301), confirmedByOwner: true }))).toBe("limit")
    const r = await call("POST", p, { text: "Obrigada! 💛", confirmedByOwner: true })
    expect(b(r)).toMatchObject({ sent: true, replyId: "r1" })
    expect(replies).toEqual([{ commentId: "c-meta-1", text: "Obrigada! 💛" }])
    expect(code(await call("POST", p, { text: "De novo", confirmedByOwner: true }))).toBe("already_replied")
    expect((await call("POST", `/comments/00000000-0000-0000-0000-000000000000/reply`, { text: "x", confirmedByOwner: true })).status).toBe(404)
  })
})
