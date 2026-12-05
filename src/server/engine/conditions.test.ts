import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import { evaluateCondition } from "./conditions"

const KEY = randomBytes(32).toString("base64")

describe("evaluateCondition", () => {
  let db: Db
  let userId: string
  const acc = async (ig: string) =>
    (await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, $3, now() + interval '50 days') returning id`,
      [userId, ig, encrypt("t", KEY)],
    ))[0].id
  const contact = async (accountId: string, igsid: string, channel: string | null = null) =>
    (await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, source_channel) values ($1, $2, $3) returning id`, [accountId, igsid, channel]))[0].id

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    userId = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`))[0].id
  })

  it("has_tag only counts tags of the same account, ignoring case", async () => {
    const a = await acc("1")
    const b = await acc("2")
    const c = await contact(a, "u1")
    const [t] = await db.query<{ id: string }>(`insert into tags (ig_account_id, name) values ($1, 'Cliente') returning id`, [a])
    await db.query(`insert into tags (ig_account_id, name) values ($1, 'VIP')`, [b])
    await db.query(`insert into contact_tags (contact_id, tag_id) values ($1, $2)`, [c, t.id])
    expect(await evaluateCondition(db, { kind: "has_tag", tag: "cliente" }, { id: a }, c)).toBe(true)
    expect(await evaluateCondition(db, { kind: "has_tag", tag: "vip" }, { id: a }, c)).toBe(false)
    expect(await evaluateCondition(db, { kind: "has_tag", tag: "cliente" }, { id: b }, c)).toBe(false)
  })

  it("origin matches the first channel", async () => {
    const a = await acc("1")
    const c = await contact(a, "u1", "instagram_story")
    expect(await evaluateCondition(db, { kind: "origin", channels: ["instagram_story", "whatsapp"] }, { id: a }, c)).toBe(true)
    expect(await evaluateCondition(db, { kind: "origin", channels: ["instagram_comment"] }, { id: a }, c)).toBe(false)
    const none = await contact(a, "u2")
    expect(await evaluateCondition(db, { kind: "origin", channels: ["instagram_comment"] }, { id: a }, none)).toBe(false)
  })

  it("has_field is true once the data was given", async () => {
    const a = await acc("1")
    const c = await contact(a, "u1")
    expect(await evaluateCondition(db, { kind: "has_field", field: "phone" }, { id: a }, c)).toBe(false)
    await db.query(`insert into custom_fields (ig_account_id, key, label) values ($1, 'telefone', 'Telefone')`, [a])
    await db.query(`insert into contact_field_values (contact_id, field_id, value) select $1, id, '11912345678' from custom_fields where key = 'telefone'`, [c])
    expect(await evaluateCondition(db, { kind: "has_field", field: "phone" }, { id: a }, c)).toBe(true)
  })

  it("office_hours follows the owner's time zone", async () => {
    const a = await acc("1")
    const c = await contact(a, "u1")
    await db.query(`update users set timezone = 'America/Sao_Paulo' where id = $1`, [userId])
    const cond = { kind: "office_hours" as const, days: [1, 2, 3, 4, 5], start: "09:00", end: "18:00" }
    // Wednesday 2026-12-02 15:00 UTC = 12:00 in São Paulo
    expect(await evaluateCondition(db, cond, { id: a, user_id: userId }, c, new Date("2026-12-02T15:00:00Z"))).toBe(true)
    // Saturday
    expect(await evaluateCondition(db, cond, { id: a, user_id: userId }, c, new Date("2026-12-05T15:00:00Z"))).toBe(false)
  })
})
