import { beforeEach, describe, expect, it } from "vitest"
import { randomBytes } from "node:crypto"
import { openDb, type Db } from "../db"
import { storeWaEvents, toWaItems } from "./webhook"
import { connectWhatsAppNumber, disconnectWhatsAppNumber, listWhatsAppNumbers } from "./numbers"

const KEY = randomBytes(32).toString("base64")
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
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ;[{ id: u1 }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@x.com', 'x') returning id`)
    ;[{ id: u2 }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('b@x.com', 'x') returning id`)
    await storeWaEvents(db, toWaItems(body("1453712711165937")))
  })

  it("shows a detected number, connects it as its own account, and disconnects", async () => {
    let [n] = await listWhatsAppNumbers(db, u1)
    expect(n).toMatchObject({ phone_number_id: "1453712711165937", display_phone: "15558773458", events: 1, account_id: null })
    expect(await connectWhatsAppNumber(db, u1, n.phone_number_id, KEY)).toBe(true)
    ;[n] = await listWhatsAppNumbers(db, u1)
    expect(n.account_username).toBe("+15558773458")
    const [a] = await db.query<{ platform: string }>(`select platform from ig_accounts where ig_user_id = $1`, [n.phone_number_id])
    expect(a.platform).toBe("whatsapp")
    await disconnectWhatsAppNumber(db, u1, n.phone_number_id)
    expect((await listWhatsAppNumbers(db, u1))[0].account_id).toBeNull()
    expect(await connectWhatsAppNumber(db, u1, n.phone_number_id, KEY)).toBe(true) // reconnect
  })

  it("another user cannot take a connected number, nor connect one that never sent events", async () => {
    await connectWhatsAppNumber(db, u1, "1453712711165937", KEY)
    expect(await connectWhatsAppNumber(db, u2, "1453712711165937", KEY)).toBe(false)
    expect(await listWhatsAppNumbers(db, u2)).toEqual([])
    expect(await connectWhatsAppNumber(db, u1, "999999999", KEY)).toBe(false)
  })
})
