import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { defaultWizard, type Wizard } from "@/lib/wizard"
import { saveAutomation } from "./automations"
import { createFlowAutomation, loadFlow, publishFlow, resetToForm, saveFlowDraft, saveFlowTrigger } from "./flow-draft"
import { cleanGraph } from "./engine/clean"
import type { Graph } from "./engine/graph"

const KEY = randomBytes(32).toString("base64")

describe("visual editor server side", () => {
  let db: Db
  let userId: string
  let other: string
  let accountId: string
  let id: string

  const wiz = (): Wizard => ({
    ...defaultWizard(accountId),
    name: "Guia",
    scope: "any",
    match: "words",
    include: ["guia"],
    opening: { text: "Oi", button: "Quero", extra: [] },
    askFollow: { on: false, text: "", button: "", maxAsks: 3 },
    link: {
      on: true,
      text: "Aqui",
      links: [{ title: "Baixar", url: "https://x.com" }],
    },
  })

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    userId = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`))[0].id
    other = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@e.f', 'x') returning id`))[0].id
    accountId = (
      await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, '1', 'conta', $2, now() + interval '50 days') returning id`,
        [userId, encrypt("t", KEY)],
      )
    )[0].id
    const r = await saveAutomation(db, userId, null, wiz(), true, "pt")
    if (!r.ok) throw new Error("setup")
    id = r.id
  })

  const draftWithCondition = async (): Promise<Graph> => {
    const f = (await loadFlow(db, userId, id, "pt"))!
    const g = structuredClone(f.graph)
    g.nodes.push({
      id: "c",
      type: "condition",
      condition: { kind: "has_tag", tag: "cliente" },
      yes: "link",
      no: "end",
      pos: { x: 10, y: 20 },
    })
    g.nodes[0] = {
      ...g.nodes[0],
      buttons: [{ id: "yes", type: "postback", title: "Quero", next: "c" }],
    } as Graph["nodes"][number]
    return g
  }

  it("opens with the live graph, and saving a draft leaves what is live untouched", async () => {
    const before = (await loadFlow(db, userId, id, "pt"))!
    expect(before.hasDraft).toBe(false)
    const g = await draftWithCondition()
    expect(await saveFlowDraft(db, userId, id, g)).toMatchObject({ ok: true })
    const live = await db.query<{ graph: Graph }>(`select v.graph from automation_versions v join automations a on a.live_version_id = v.id where a.id = $1`, [
      id,
    ])
    expect(live[0].graph.nodes.some((n) => n.type === "condition")).toBe(false)
    const after = (await loadFlow(db, userId, id, "pt"))!
    expect(after.hasDraft).toBe(true)
    expect(after.kind).toBe("flow")
    expect(after.graph.nodes.find((n) => n.id === "c")?.pos).toEqual({
      x: 10,
      y: 20,
    })
  })

  it("publishing makes the draft live as a new version, with the form's trigger", async () => {
    await saveFlowDraft(db, userId, id, await draftWithCondition())
    expect(await publishFlow(db, userId, id, "pt")).toEqual({ ok: true })
    const [a] = await db.query<{
      n: number
      has_draft: boolean
      status: string
    }>(
      `select (select count(*)::int from automation_versions where automation_id = a.id) n, draft_graph is not null has_draft, status from automations a where id = $1`,
      [id],
    )
    expect(a).toEqual({ n: 2, has_draft: false, status: "live" })
    const [t] = await db.query<{ keywords_include: string[] }>(`select keywords_include from triggers where automation_id = $1`, [id])
    expect(t.keywords_include).toEqual(["guia"])
  })

  it("a draft with errors saves but does not go live", async () => {
    const g = await draftWithCondition()
    ;(g.nodes.find((n) => n.id === "c") as { yes: string }).yes = "ghost"
    expect(await saveFlowDraft(db, userId, id, g)).toMatchObject({ ok: true })
    const r = await publishFlow(db, userId, id, "pt")
    expect(r).toMatchObject({ ok: false, error: "invalid" })
    const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from automation_versions where automation_id = $1`, [id])
    expect(n).toBe(1)
  })

  it("another user cannot read, save or publish it", async () => {
    expect(await loadFlow(db, other, id, "pt")).toBeNull()
    expect(await saveFlowDraft(db, other, id, await draftWithCondition())).toEqual({ ok: false, error: "not_found" })
    expect(await publishFlow(db, other, id, "pt")).toEqual({
      ok: false,
      error: "not_found",
    })
    expect(await resetToForm(db, other, id)).toBe(false)
  })

  it("the form no longer saves a flow made in the editor, until it goes back to the form", async () => {
    await saveFlowDraft(db, userId, id, await draftWithCondition())
    const blocked = await saveAutomation(db, userId, id, wiz(), true, "pt")
    expect(blocked.ok).toBe(false)
    expect(await resetToForm(db, userId, id)).toBe(true)
    expect((await loadFlow(db, userId, id, "pt"))!.hasDraft).toBe(false)
    expect((await saveAutomation(db, userId, id, wiz(), true, "pt")).ok).toBe(true)
  })

  it("cleanGraph cuts sizes, drops unknown fields and refuses broken nodes", () => {
    const g = cleanGraph({
      start: "a",
      nodes: [
        {
          id: "a",
          type: "send_message",
          text: "x".repeat(900),
          buttons: [1, 2, 3, 4].map((i) => ({
            id: `b${i}`,
            type: "postback",
            title: "t".repeat(40),
          })),
          evil: "<script>",
        },
      ],
    })!
    const n = g.nodes[0] as {
      text: string
      buttons: { title: string }[]
      evil?: string
    }
    expect(n.text.length).toBe(640)
    expect(n.buttons).toHaveLength(3)
    expect(n.buttons[0].title.length).toBe(20)
    expect(n.evil).toBeUndefined()
    expect(cleanGraph({ start: "a", nodes: [{ id: "a", type: "rm_rf" }] })).toBeNull()
    expect(cleanGraph({ start: "", nodes: [] })).toBeNull()
  })

  it("a new automation born in the visual editor is a draft with one first message", async () => {
    const r = await createFlowAutomation(db, userId, { name: "Nova", accountId }, "pt")
    if (!r.ok) throw new Error("create")
    const f = (await loadFlow(db, userId, r.id, "pt"))!
    expect(f).toMatchObject({ kind: "flow", status: "draft", hasDraft: true })
    expect(f.graph.nodes).toHaveLength(1)
    expect(f.graph.nodes[0]).toMatchObject({ id: "open", private_reply: true })
    expect(await createFlowAutomation(db, userId, { name: " ", accountId }, "pt")).toEqual({ ok: false, error: "name" })
    expect(await createFlowAutomation(db, other, { name: "x", accountId }, "pt")).toEqual({ ok: false, error: "account" })
  })

  it("the trigger of a visual automation is saved apart from its drawn messages", async () => {
    const r = await createFlowAutomation(db, userId, { name: "Nova", accountId }, "pt")
    if (!r.ok) throw new Error("create")
    const w = { ...wiz(), name: "Nova 2", scope: "any" as const, include: ["preço"] }
    expect(await saveFlowTrigger(db, userId, r.id, w, "pt")).toEqual({ ok: true })
    const [a] = await db.query<{ name: string; graph: Graph }>(`select name, draft_graph graph from automations where id = $1`, [r.id])
    expect(a.name).toBe("Nova 2")
    expect(a.graph.nodes).toHaveLength(1)
    // a half-filled trigger is refused with the form's own messages
    const bad = await saveFlowTrigger(db, userId, r.id, { ...w, scope: "specific", posts: [] }, "pt")
    expect(bad.ok).toBe(false)
    // an automation from the form is not edited this way
    expect((await saveFlowTrigger(db, userId, id, w, "pt")).ok).toBe(false)
  })
})
