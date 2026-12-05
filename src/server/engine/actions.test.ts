import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import { runActions } from "./actions"
import { cleanGraph } from "./clean"
import { validateGraph } from "./validate"
import { createUserField } from "../contact-fields"

const KEY = randomBytes(32).toString("base64")

describe("flow actions", () => {
  let db: Db
  let userId: string
  let a: string
  let b: string
  let c: string
  const acc = async (ig: string) =>
    (await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, $3, now() + interval '50 days') returning id`,
      [userId, ig, encrypt("t", KEY)],
    ))[0].id
  const tagsOf = async (contact: string) =>
    (await db.query<{ name: string }>(`select t.name from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = $1 order by t.name`, [contact])).map((r) => r.name)

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    userId = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`))[0].id
    a = await acc("1")
    b = await acc("2")
    c = (await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid) values ($1, 'u1') returning id`, [a]))[0].id
  })

  it("adds and removes tags in the account of the contact only", async () => {
    await runActions(db, { id: a }, c, [{ kind: "add_tag", tag: "Lead Quente" }, { kind: "add_tag", tag: "pediu guia" }])
    expect(await tagsOf(c)).toEqual(["lead quente", "pediu guia"])
    expect((await db.query(`select 1 from tags where ig_account_id = $1`, [b])).length).toBe(0)
    await runActions(db, { id: a }, c, [{ kind: "remove_tag", tag: "pediu guia" }])
    expect(await tagsOf(c)).toEqual(["lead quente"])
  })

  it("a flow tag comes back even if a person removed it before", async () => {
    await db.query(`insert into contact_tags_removed (contact_id, tag_name) values ($1, 'vip')`, [c])
    await runActions(db, { id: a }, c, [{ kind: "add_tag", tag: "vip" }])
    expect(await tagsOf(c)).toEqual(["vip"])
  })

  it("sets a field, checks choice options, and skips what no longer exists", async () => {
    await createUserField(db, userId, "Procedimento", "choice", ["Botox", "Facetas"])
    const done = await runActions(db, { id: a }, c, [
      { kind: "set_field", field: "procedimento", value: "facetas" },
      { kind: "set_field", field: "procedimento", value: "lentes" },
      { kind: "set_field", field: "naoexiste", value: "x" },
    ])
    expect(done).toEqual(["set_field"])
    const [v] = await db.query<{ value: string; by_ai: boolean }>(`select value, by_ai from contact_field_values`)
    expect(v).toEqual({ value: "Facetas", by_ai: false })
  })

  it("moves the card by stage name, creating it first, and never to a lost stage", async () => {
    expect(await runActions(db, { id: a }, c, [{ kind: "move_stage", stage: "Perdido" }])).toEqual([])
    expect(await runActions(db, { id: a }, c, [{ kind: "move_stage", stage: "qualificado" }])).toEqual(["move_stage"])
    const [d] = await db.query<{ name: string }>(`select s.name from crm_deals d join crm_stages s on s.id = d.stage_id where d.contact_id = $1`, [c])
    expect(d.name.toLowerCase()).toBe("qualificado")
  })
})

describe("the actions node in a graph", () => {
  it("is cleaned, validated and followed like any step", () => {
    const g = cleanGraph({
      start: "m",
      nodes: [
        { id: "m", type: "send_message", text: "oi", next: "act" },
        { id: "act", type: "actions", items: [{ kind: "add_tag", tag: "x" }, { kind: "nope" }, { kind: "move_stage", stage: "Novo" }], next: "end" },
      ],
    })!
    const act = g.nodes[1]
    expect(act.type === "actions" && act.items.length).toBe(2)
    expect(validateGraph(g)).toEqual([])
    const bad = cleanGraph({ start: "act", nodes: [{ id: "act", type: "actions", items: [{ kind: "add_tag", tag: " " }], next: "end" }] })!
    expect(validateGraph(bad).map((i) => i.code)).toEqual(["bad_action"])
    const empty = cleanGraph({ start: "act", nodes: [{ id: "act", type: "actions", items: [], next: "end" }] })!
    expect(validateGraph(empty).map((i) => i.code)).toEqual(["bad_action"])
  })
})
