import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { cleanFilter, createSegment, deleteSegment, listSegments, MAX_SEGMENTS, sameFilter } from "./contact-segments"
import { listContactsWithData } from "./contact-fields"

describe("contact segments and the e-mail filter", () => {
  let db: Db
  let userId: string
  let other: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    userId = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`))[0].id
    other = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@e.f', 'x') returning id`))[0].id
  })

  it("cleans the filter and compares filters", () => {
    expect(cleanFilter({ q: "  ana ", tag: "vip", source: "nope", email: true, junk: 1 })).toEqual({ q: "ana", tag: "vip", email: true })
    expect(sameFilter({ q: "a" }, { q: "a", email: false })).toBe(true)
    expect(sameFilter({ q: "a" }, { q: "b" })).toBe(false)
  })

  it("saves, lists and deletes only the owner's segments; refuses empty, duplicate and too many", async () => {
    expect(await createSegment(db, userId, "Leads com e-mail", { tag: "lead quente", email: true })).toBe("ok")
    expect(await createSegment(db, userId, "leads com e-mail", { tag: "x" })).toBe("exists")
    expect(await createSegment(db, userId, "Vazio", {})).toBe("empty")
    expect(await createSegment(db, userId, "  ", { tag: "x" })).toBe("bad_name")
    const [seg] = await listSegments(db, userId)
    expect(seg).toMatchObject({ name: "Leads com e-mail", filter: { tag: "lead quente", email: true } })
    expect(await listSegments(db, other)).toEqual([])
    await deleteSegment(db, other, seg.id)
    expect(await listSegments(db, userId)).toHaveLength(1)
    await deleteSegment(db, userId, seg.id)
    expect(await listSegments(db, userId)).toHaveLength(0)
    for (let i = 0; i < MAX_SEGMENTS; i++) await createSegment(db, userId, `s${i}`, { q: `q${i}` })
    expect(await createSegment(db, userId, "one more", { q: "z" })).toBe("too_many")
  })

  it("the has-email filter matches the e-mail column or the e-mail field", async () => {
    const [a] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, '1', 'c', 'x', now() + interval '30 days') returning id`,
      [userId],
    )
    const mk = async (igsid: string, email: string | null) =>
      (await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, email) values ($1, $2, $3) returning id`, [a.id, igsid, email]))[0].id
    await mk("p1", "x@y.z")
    const viaField = await mk("p2", null)
    await mk("p3", null)
    const [f] = await db.query<{ id: string }>(`insert into custom_fields (ig_account_id, key, label, type) values ($1, 'email', 'E-mail', 'email') returning id`, [a.id])
    await db.query(`insert into contact_field_values (contact_id, field_id, value) values ($1, $2, 'ana@mail.com')`, [viaField, f.id])
    expect((await listContactsWithData(db, userId)).length).toBe(3)
    const withMail = await listContactsWithData(db, userId, { email: true })
    expect(withMail.map((c) => c.igsid).sort()).toEqual(["p1", "p2"])
  })
})
