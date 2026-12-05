import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import type { InstagramClient } from "../instagram"
import { backfillProfilePics } from "./engine"

const KEY = randomBytes(32).toString("base64")

describe("profile photos", () => {
  let db: Db
  let accountId: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const u = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`))[0].id
    accountId = (await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, '1', 'c', $2, now() + interval '30 days') returning id`,
      [u, encrypt("tok", KEY)],
    ))[0].id
  })
  const ig = (fn: InstagramClient["getProfilePic"]) => ({ getProfilePic: fn }) as unknown as InstagramClient
  const pic = async (igsid: string) => (await db.query<{ profile_pic_url: string | null; profile_pic_at: Date | null }>(`select profile_pic_url, profile_pic_at from contacts where igsid = $1`, [igsid]))[0]

  it("fetches the photo of contacts that never had one, once, and keeps it", async () => {
    await db.query(`insert into contacts (ig_account_id, igsid) values ($1, 'p1'), ($1, 'p2')`, [accountId])
    const asked: string[] = []
    const deps = { db, ig: ig(async (_t, id) => (asked.push(id), `https://cdn/${id}.jpg`)), encKey: KEY }
    expect(await backfillProfilePics(deps)).toBe(2)
    expect((await pic("p1")).profile_pic_url).toBe("https://cdn/p1.jpg")
    expect((await pic("p2")).profile_pic_at).not.toBeNull()
    // a second cycle has nothing left to fetch
    expect(await backfillProfilePics(deps)).toBe(0)
    expect(asked.sort()).toEqual(["p1", "p2"])
  })

  it("a failing Meta call leaves the photo empty and is not repeated at once", async () => {
    await db.query(`insert into contacts (ig_account_id, igsid) values ($1, 'p1')`, [accountId])
    let calls = 0
    const deps = { db, ig: ig(async () => { calls++; throw new Error("meta down") }), encKey: KEY }
    await backfillProfilePics(deps)
    await backfillProfilePics(deps)
    expect(calls).toBe(1)
    const p = await pic("p1")
    expect(p.profile_pic_url).toBeNull()
    expect(p.profile_pic_at).not.toBeNull()
  })

  it("does nothing for a channel without photos (WhatsApp) or an account that is not ok", async () => {
    await db.query(`insert into contacts (ig_account_id, igsid) values ($1, 'p1')`, [accountId])
    await db.query(`update ig_accounts set status = 'expired' where id = $1`, [accountId])
    expect(await backfillProfilePics({ db, ig: ig(async () => "x"), encKey: KEY })).toBe(0)
  })
})
