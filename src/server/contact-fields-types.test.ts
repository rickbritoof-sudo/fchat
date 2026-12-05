import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { plausible } from "./ai/contact-data"
import { cleanOptions, createUserField, listUserFields, listUserTags, createUserTag, setContactField, setUserTagColor } from "./contact-fields"

describe("tag colors and field types", () => {
  let db: Db
  let userId: string
  let contactId: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    const [a] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, '1', 'clinica', 'x', now() + interval '30 days') returning id`,
      [userId],
    )
    const [c] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid) values ($1, 'p1') returning id`, [a.id])
    contactId = c.id
  })

  it("sets and clears a tag color, only from the palette", async () => {
    await createUserTag(db, userId, "lead quente")
    await setUserTagColor(db, userId, "lead quente", "green")
    expect((await listUserTags(db, userId))[0].color).toBe("green")
    await setUserTagColor(db, userId, "lead quente", "pink" as never)
    expect((await listUserTags(db, userId))[0].color).toBe("green")
    await setUserTagColor(db, userId, "lead quente", null)
    expect((await listUserTags(db, userId))[0].color).toBeNull()
  })

  it("cleans options of a choice field", () => {
    expect(cleanOptions([" Botox ", "botox", "Facetas"])).toEqual(["Botox", "Facetas"])
    expect(cleanOptions(["só uma"])).toBeNull()
    expect(cleanOptions(Array.from({ length: 13 }, (_, i) => `o${i}`))).toBeNull()
  })

  it("a choice field needs options and a typed value must be one of them", async () => {
    expect(await createUserField(db, userId, "Procedimento", "choice", ["a"])).toBe("bad_options")
    expect(await createUserField(db, userId, "Procedimento", "choice", ["Botox", "Facetas"])).toBeNull()
    const f = (await listUserFields(db, userId)).find((x) => x.key === "procedimento")
    expect(f?.type).toBe("choice")
    expect(f?.options).toEqual(["Botox", "Facetas"])
    expect(await setContactField(db, userId, contactId, "procedimento", "lentes")).toBe(false)
    expect(await setContactField(db, userId, contactId, "procedimento", "facetas")).toBe(true)
    const [v] = await db.query<{ value: string }>(`select value from contact_field_values`)
    expect(v.value).toBe("Facetas")
  })

  it("the AI only fills a choice with a real option, and a phone field needs a number said in the message", async () => {
    const choice = { key: "procedimento", label: "P", type: "choice", options: ["Botox", "Facetas"] }
    expect(plausible(choice, "facetas", "quero facetas")).toBe(true)
    expect(plausible(choice, "clareamento", "quero clareamento")).toBe(false)
    const phone = { key: "whats_extra", label: "W", type: "phone" }
    expect(plausible(phone, "11 98888-7777", "meu zap 11 98888 7777")).toBe(true)
    expect(plausible(phone, "11 98888-7777", "oi")).toBe(false)
  })
})
