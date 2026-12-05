import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { postStats } from "./post-stats"

describe("post stats", () => {
  let db: Db
  let a: string
  let b: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const u = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`))[0].id
    const acc = async (ig: string) =>
      (await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, 'x', now() + interval '30 days') returning id`,
        [u, ig],
      ))[0].id
    a = await acc("1")
    b = await acc("2")
  })

  it("counts comments, contacts, leads and automations of a post, inside one account", async () => {
    const mk = async (acct: string, igsid: string, post: string | null, email: string | null = null) =>
      (await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, source_post_id, email) values ($1, $2, $3, $4) returning id`, [acct, igsid, post, email]))[0].id
    await mk(a, "p1", "m1")
    const withPhone = await mk(a, "p2", "m1")
    await mk(a, "p3", "m1", "x@y.z")
    await mk(a, "p4", "m2")
    await mk(b, "p5", "m1") // another account, same media id: not counted
    const [f] = await db.query<{ id: string }>(`insert into custom_fields (ig_account_id, key, label) values ($1, 'telefone', 'Telefone') returning id`, [a])
    await db.query(`insert into contact_field_values (contact_id, field_id, value) values ($1, $2, '11988887777')`, [withPhone, f.id])
    for (const [i, media] of ["m1", "m1", "m2"].entries())
      await db.query(`insert into comment_events (ig_account_id, comment_id, media_id, igsid, text, commented_at) values ($1, $2, $3, 'p', 'oi', now())`, [a, `c${i}`, media])
    const [auto] = await db.query<{ id: string }>(`insert into automations (ig_account_id, name, kind, template, status) values ($1, 'Guia', 'quick', 'comment_dm', 'live') returning id`, [a])
    await db.query(`insert into triggers (automation_id, ig_account_id, type, post_scope, media_id, media_ids, is_active) values ($1, $2, 'comment', 'specific', 'm1', array['m1'], true)`, [auto.id, a])

    const s = await postStats(db, a, ["m1", "m2", "m3"])
    expect(s.m1).toEqual({ comments: 2, contacts: 3, leads: 2, automations: ["Guia"] })
    expect(s.m2).toEqual({ comments: 1, contacts: 1, leads: 0, automations: [] })
    expect(s.m3).toEqual({ comments: 0, contacts: 0, leads: 0, automations: [] })
    expect(await postStats(db, a, [])).toEqual({})
  })
})
