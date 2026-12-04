import { beforeEach, describe, expect, it } from "vitest"
import { randomBytes } from "node:crypto"
import { openDb, type Db } from "../db"
import { storeWaEvents, toWaItems } from "./webhook"
import { linkWhatsAppNumber, listWhatsAppNumbers, unlinkWhatsAppNumber } from "./numbers"

const body = (phone: string) => ({
  object: "whatsapp_business_account",
  entry: [
    {
      id: "W1",
      changes: [
        {
          field: "messages",
          value: {
            metadata: { display_phone_number: "15558773458", phone_number_id: phone },
            messages: [{ id: `wamid.${phone}`, from: "5511966633876", type: "text" }],
          },
        },
      ],
    },
  ],
})

describe("whatsapp numbers", () => {
  let db: Db
  let u1: string
  let u2: string
  let acc: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ;[{ id: u1 }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@x.com', 'x') returning id`)
    ;[{ id: u2 }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('b@x.com', 'x') returning id`)
    ;[{ id: acc }] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, '1', 'sares', $2, now() + interval '50 days') returning id`,
      [u1, randomBytes(8)],
    )
    await storeWaEvents(db, toWaItems(body("1453712711165937")))
  })

  it("shows a detected number, then links it to an account", async () => {
    let [n] = await listWhatsAppNumbers(db, u1)
    expect(n).toMatchObject({ phone_number_id: "1453712711165937", display_phone: "15558773458", events: 1, account_id: null })
    expect(await linkWhatsAppNumber(db, u1, n.phone_number_id, acc)).toBe(true)
    ;[n] = await listWhatsAppNumbers(db, u1)
    expect(n.account_username).toBe("sares")
    await unlinkWhatsAppNumber(db, u1, n.phone_number_id)
    expect((await listWhatsAppNumbers(db, u1))[0].account_id).toBeNull()
  })

  it("does not link to someone else's account, nor take a number another user linked", async () => {
    expect(await linkWhatsAppNumber(db, u2, "1453712711165937", acc)).toBe(false)
    await linkWhatsAppNumber(db, u1, "1453712711165937", acc)
    expect(await listWhatsAppNumbers(db, u2)).toEqual([])
  })
})
