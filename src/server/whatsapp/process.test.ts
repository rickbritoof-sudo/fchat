import { beforeEach, describe, expect, it } from "vitest"
import { randomBytes } from "node:crypto"
import { openDb, type Db } from "../db"
import type { EngineDeps } from "../engine/engine"
import { storeWaEvents, toWaItems } from "./webhook"
import { connectWhatsAppNumber } from "./numbers"
import { inboundText, processWhatsApp } from "./process"
import { toWhatsAppPayload } from "./client"

const KEY = randomBytes(32).toString("base64")
const wa = (phone: string, from: string, id: string, text: string) => ({
  object: "whatsapp_business_account",
  entry: [{ id: "W1", changes: [{ field: "messages", value: {
    metadata: { display_phone_number: "15558773458", phone_number_id: phone },
    contacts: [{ wa_id: from, profile: { name: "Ana" } }],
    messages: [{ id, from, type: "text", text: { body: text } }],
  } }] }],
})

describe("whatsapp processing", () => {
  let db: Db
  let deps: EngineDeps
  let user: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ;[{ id: user }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@x.com', 'x') returning id`)
    deps = { db, encKey: KEY, ig: {} as never }
  })

  it("a message becomes a contact and a conversation message, on the account of that number only", async () => {
    await storeWaEvents(db, toWaItems(wa("11111111", "5511900001111", "wamid.1", "oi")))
    await storeWaEvents(db, toWaItems(wa("22222222", "5511900001111", "wamid.2", "olá")))
    // nothing is created for numbers nobody connected
    expect(await processWhatsApp(deps)).toBe(2)
    expect(await db.query(`select 1 from contacts`)).toHaveLength(0)
    await storeWaEvents(db, toWaItems(wa("11111111", "5511900001111", "wamid.3", "quero botox")))
    await connectWhatsAppNumber(db, user, "11111111", KEY)
    await processWhatsApp(deps)
    const rows = await db.query<{ igsid: string; name: string; source_channel: string; n: number }>(
      `select c.igsid, c.name, c.source_channel, (select count(*)::int from messages m where m.contact_id = c.id) n from contacts c`,
    )
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ igsid: "5511900001111", name: "Ana", source_channel: "whatsapp", n: 2 })
  })

  it("reads text from buttons and captions, and builds WhatsApp payloads", () => {
    expect(inboundText({ type: "interactive", interactive: { button_reply: { title: "Sim" } } })).toEqual({ text: "Sim", kind: "text" })
    expect(inboundText({ type: "image", image: { caption: "foto" } })).toEqual({ text: "foto", kind: "media" })
    expect(toWhatsAppPayload("55", { text: "oi" })).toMatchObject({ type: "text", to: "55" })
    const cta = toWhatsAppPayload("55", { attachment: { type: "template", payload: { template_type: "button", text: "veja", buttons: [{ type: "web_url", title: "Abrir", url: "https://x.com" }] } } })
    expect(cta).toMatchObject({ type: "interactive", interactive: { type: "cta_url" } })
  })
})
