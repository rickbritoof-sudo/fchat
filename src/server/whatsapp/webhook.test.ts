import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { storeWaEvents, toWaItems } from "./webhook"

const body = {
  object: "whatsapp_business_account",
  entry: [
    {
      id: "WABA1",
      changes: [
        {
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { display_phone_number: "5511999990000", phone_number_id: "PN1" },
            contacts: [{ wa_id: "5511988887777", profile: { name: "Ana" } }],
            messages: [{ id: "wamid.A", from: "5511988887777", type: "text", text: { body: "oi" } }],
            statuses: [{ id: "wamid.B", status: "delivered", recipient_id: "5511988887777" }],
          },
        },
      ],
    },
  ],
}

describe("whatsapp webhook", () => {
  let db: Db
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
  })

  it("reads messages and statuses with the business number they belong to", () => {
    const items = toWaItems(body)
    expect(items.map((i) => [i.kind, i.dedupe_key, i.phone_number_id])).toEqual([
      ["message", "msg:wamid.A", "PN1"],
      ["status", "status:wamid.B:delivered", "PN1"],
    ])
    expect((items[0].payload as { profile_name: string }).profile_name).toBe("Ana")
  })

  it("ignores other products and events without a number", () => {
    expect(toWaItems({ object: "instagram", entry: [] })).toEqual([])
    expect(toWaItems({ object: "whatsapp_business_account", entry: [{ id: "W", changes: [{ field: "messages", value: {} }] }] })).toEqual([])
  })

  it("a Meta retry counts once", async () => {
    const items = toWaItems(body)
    expect(await storeWaEvents(db, items)).toBe(2)
    expect(await storeWaEvents(db, items)).toBe(0)
  })
})
