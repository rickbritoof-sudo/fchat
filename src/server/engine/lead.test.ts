import { createUserField } from "../contact-fields"
import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import type { IgMessage, InstagramClient } from "../instagram"
import { defaultWizard, validateWizard, type Wizard } from "@/lib/wizard"
import { saveAutomation } from "../automations"
import { compileWizard, wizardFromGraph } from "./compile"
import { ingest, toIngestItems } from "./ingest"
import { processPending, type EngineDeps } from "./engine"
import { parseLead } from "./lead"

const KEY = randomBytes(32).toString("base64")
const IG_ID = "17841400000000077"

describe("parseLead", () => {
  it("finds name, phone and e-mail in free text", () => {
    expect(parseLead("Maria Souza 11 98765-4321 maria@exemplo.com.br", ["name", "phone", "email"])).toEqual({
      name: "Maria Souza",
      phone: "11987654321",
      email: "maria@exemplo.com.br",
    })
  })
  it("ignores the words around the data", () => {
    expect(parseLead("oi, meu nome é joão e meu whats é +55 (11) 91234-5678", ["name", "phone"])).toEqual({
      name: "João",
      phone: "+5511912345678",
    })
  })
  it("only returns the fields asked for and rejects short numbers", () => {
    expect(parseLead("Ana 1234", ["phone"])).toEqual({})
    expect(parseLead("ana@x.com", ["name"])).toEqual({})
  })
  it("a long sentence is not taken as a name", () => {
    expect(parseLead("não quero passar isso agora não, obrigado mesmo", ["name"])).toEqual({})
  })
})

function fakeIg() {
  const sent: IgMessage[] = []
  const ig: InstagramClient = {
    async sendMessage(_t, _i, _r, message) {
      sent.push(message)
      return { message_id: `m${sent.length}` }
    },
    async replyToComment() {
      return { id: "r1" }
    },
    async getProfile() {
      return { is_user_follow_business: true }
    },
    async getMedia(_t, id) {
      return { id, timestamp: new Date(Date.now() + 60_000).toISOString() }
    },
    async listMedia() {
      return { data: [] }
    },
    async getMe() {
      return { user_id: IG_ID, username: "cuenta" }
    },
    async subscribe() {},
    async refreshToken() {
      return { access_token: "x", expires_in: 1 }
    },
  }
  return { ig, sent }
}

const textOf = (m: IgMessage) => ("attachment" in m ? m.attachment.payload.text : m.text)
const payloadOf = (m: IgMessage) => {
  if (!("attachment" in m)) throw new Error("sin template")
  const b = m.attachment.payload.buttons.find((x) => x.type === "postback")
  if (!b || b.type !== "postback") throw new Error("sin postback")
  return b.payload
}
const comment = (id: string, text: string, from = "u1") => ({
  object: "instagram",
  entry: [{ id: IG_ID, changes: [{ field: "comments", value: { id, text, from: { id: from }, media: { id: "p1" } } }] }],
})
const tap = (from: string, payload: string, mid: string) => ({
  object: "instagram",
  entry: [{ id: IG_ID, messaging: [{ sender: { id: from }, postback: { mid, payload } }] }],
})
const dm = (from: string, text: string, mid: string) => ({
  object: "instagram",
  entry: [{ id: IG_ID, messaging: [{ sender: { id: from }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, text } }] }],
})

function wizard(accountId: string, patch: Partial<Wizard> = {}): Wizard {
  return {
    ...defaultWizard(accountId, "pt"),
    name: "Guia",
    scope: "specific",
    posts: [{ id: "p1" }],
    include: ["guia"],
    askFollow: { ...defaultWizard(accountId).askFollow, on: false },
    askData: { on: true, text: "Me passa seu nome e WhatsApp?", fields: ["name", "phone"] },
    link: { text: "Aqui está o material", links: [{ title: "Abrir", url: "https://example.com/guia" }] },
    ...patch,
  }
}

describe("lead capture in the flow", () => {
  let db: Db
  let userId: string
  let accountId: string
  let f: ReturnType<typeof fakeIg>
  let deps: EngineDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`)
    userId = u.id
    const [a] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
       values ($1, $2, 'cuenta', $3, now() + interval '50 days') returning id`,
      [userId, IG_ID, encrypt("t", KEY)],
    )
    accountId = a.id
    f = fakeIg()
    deps = { db, ig: f.ig, encKey: KEY }
  })

  const hook = async (body: unknown) => {
    await ingest(db, toIngestItems(body))
    await processPending(deps)
  }
  const fields = async () =>
    Object.fromEntries(
      (
        await db.query<{ key: string; value: string; by_ai: boolean }>(
          `select f.key, v.value, v.by_ai from contact_field_values v join custom_fields f on f.id = v.field_id`,
        )
      ).map((r) => [r.key, r.value]),
    )
  const start = async () => {
    expect((await saveAutomation(db, userId, null, wizard(accountId), true, "pt")).ok).toBe(true)
    await hook(comment("c1", "guia"))
    await hook(tap("u1", payloadOf(f.sent[0]), "t1"))
  }

  it("compiles a collect step between the button and the material, and reopens in the wizard", () => {
    const w = wizard("x")
    expect(validateWizard(w, "pt")).toEqual([])
    const { graph } = compileWizard(w, "pt")
    expect(graph.nodes.map((n) => n.id)).toEqual(["open", "data", "link"])
    expect(graph.nodes.find((n) => n.id === "data")).toMatchObject({ type: "collect", fields: ["name", "phone"], next: "link" })
    expect(wizardFromGraph({ name: "Guia", accountId: "x" }, graph, compileWizard(w, "pt").trigger).askData).toMatchObject({
      on: true,
      fields: ["name", "phone"],
    })
  })

  it("validation: text and at least one field", () => {
    const issues = validateWizard(wizard("x", { askData: { on: true, text: "", fields: [] } }), "pt").map((i) => i.field)
    expect(issues.filter((x) => x === "askData").length).toBe(2)
  })

  it("asks, waits, saves the answer and only then sends the material", async () => {
    await start()
    expect(textOf(f.sent[1])).toBe("Me passa seu nome e WhatsApp?")
    expect(f.sent).toHaveLength(2)
    const [run] = await db.query<{ status: string; waiting_for: string }>(`select status, waiting_for from flow_runs`)
    expect(run).toMatchObject({ status: "waiting", waiting_for: "input" })

    await hook(dm("u1", "Maria Souza, 11 98765-4321", "d1"))
    expect(textOf(f.sent[2])).toBe("Aqui está o material")
    expect(await fields()).toMatchObject({ nome: "Maria Souza", telefone: "11987654321" })
    const steps = await db.query<{ step: string }>(`select step from automation_events where step = 'lead_captured'`)
    expect(steps).toHaveLength(1)
    const [done] = await db.query<{ status: string }>(`select status from flow_runs`)
    expect(done.status).toBe("done")
  })

  it("asks again for what is missing, then delivers", async () => {
    await start()
    await hook(dm("u1", "Maria", "d1"))
    expect(textOf(f.sent[2])).toContain("seu WhatsApp")
    expect(f.sent.map(textOf)).not.toContain("Aqui está o material")
    await hook(dm("u1", "11 98765-4321", "d2"))
    expect(textOf(f.sent[3])).toBe("Aqui está o material")
  })

  it("after 3 asks without the data, a person takes over and the material is not sent", async () => {
    await start()
    await hook(dm("u1", "por quê?", "d1"))
    await hook(dm("u1", "não sei", "d2"))
    await hook(dm("u1", "hmm ok então tá bom depois vejo isso", "d3"))
    expect(f.sent.map(textOf)).not.toContain("Aqui está o material")
    expect(f.sent).toHaveLength(4) // first DM, ask, 2 reminders
    const [c] = await db.query<{ ai_mode: string; ai_handoff_reason: string; inbox_status: string }>(
      `select ai_mode, ai_handoff_reason, inbox_status from contacts`,
    )
    expect(c).toMatchObject({ ai_mode: "human", ai_handoff_reason: "lead_incomplete", inbox_status: "open" })
    const [run] = await db.query<{ status: string }>(`select status from flow_runs`)
    expect(run.status).toBe("done")
  })

  it("an actions step after the data tags the contact and moves the card, then the material goes out", async () => {
    expect((await saveAutomation(db, userId, null, wizard(accountId), true, "pt")).ok).toBe(true)
    const [v] = await db.query<{ id: string; graph: { nodes: { id: string; next?: string }[] } }>(`select id, graph from automation_versions`)
    const graph = {
      ...v.graph,
      nodes: [
        ...v.graph.nodes.map((n) => (n.id === "data" ? { ...n, next: "act" } : n)),
        { id: "act", type: "actions", items: [{ kind: "add_tag", tag: "lead quente" }, { kind: "move_stage", stage: "Qualificado" }], next: "link" },
      ],
    }
    await db.query(`update automation_versions set graph = $2 where id = $1`, [v.id, JSON.stringify(graph)])
    await hook(comment("c1", "guia"))
    await hook(tap("u1", payloadOf(f.sent[0]), "t1"))
    await hook(dm("u1", "Maria Souza, 11 98765-4321", "d1"))
    expect(textOf(f.sent[2])).toBe("Aqui está o material")
    const tags = await db.query<{ name: string }>(`select t.name from contact_tags ct join tags t on t.id = ct.tag_id`)
    expect(tags.map((t) => t.name)).toEqual(["lead quente"])
    const [d] = await db.query<{ name: string }>(`select s.name from crm_deals d join crm_stages s on s.id = d.stage_id`)
    expect(d.name).toBe("Qualificado")
  })

  it("extra questions: a choice with quick replies, a typed answer that must fit, an optional one that can be skipped", async () => {
    expect((await saveAutomation(db, userId, null, wizard(accountId), true, "pt")).ok).toBe(true)
    await createUserField(db, userId, "Procedimento", "choice", ["Botox", "Facetas"])
    await createUserField(db, userId, "Cidade")
    const [v] = await db.query<{ id: string; graph: { nodes: Record<string, unknown>[] } }>(`select id, graph from automation_versions`)
    const graph = {
      ...v.graph,
      nodes: v.graph.nodes.map((n) =>
        n.id === "data"
          ? {
              ...n,
              fields: ["name"],
              skip_label: "Pular",
              extras: [
                { field: "procedimento", ask: "Qual procedimento?" },
                { field: "cidade", ask: "Qual cidade?", optional: true },
              ],
            }
          : n,
      ),
    }
    await db.query(`update automation_versions set graph = $2 where id = $1`, [v.id, JSON.stringify(graph)])
    const quickOf = (m: IgMessage) => ("quick_replies" in m ? (m.quick_replies ?? []) : [])
    const choose = (from: string, payload: string, title: string, mid: string) => ({
      object: "instagram",
      entry: [{ id: IG_ID, messaging: [{ sender: { id: from }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, text: title, quick_reply: { payload } } }] }],
    })

    await hook(comment("c1", "guia"))
    await hook(tap("u1", payloadOf(f.sent[0]), "t1"))
    await hook(dm("u1", "Maria", "d1"))
    expect(textOf(f.sent[2])).toBe("Qual procedimento?")
    expect(quickOf(f.sent[2]).map((q) => q.title)).toEqual(["Botox", "Facetas"])

    // a typed answer that is not an option is asked again, nothing is saved
    await hook(dm("u1", "lentes", "d2"))
    expect(textOf(f.sent[3])).toContain("Procedimento")
    expect(await fields()).not.toHaveProperty("procedimento")

    // tapping an option counts as the answer
    const facetas = quickOf(f.sent[2])[1]
    await hook(choose("u1", facetas.payload, "Facetas", "q1"))
    expect(await fields()).toMatchObject({ nome: "Maria", procedimento: "Facetas" })
    expect(textOf(f.sent[4])).toBe("Qual cidade?")
    expect(quickOf(f.sent[4]).map((q) => q.title)).toEqual(["Pular"])

    // skipping the optional question goes on to the material
    await hook(choose("u1", quickOf(f.sent[4])[0].payload, "Pular", "q2"))
    expect(await fields()).not.toHaveProperty("cidade")
    expect(textOf(f.sent[5])).toBe("Aqui está o material")
    const [run] = await db.query<{ status: string }>(`select status from flow_runs`)
    expect(run.status).toBe("done")
  })

  describe("e-mail consent", () => {
    const setup = async () => {
      expect((await saveAutomation(db, userId, null, wizard(accountId), true, "pt")).ok).toBe(true)
      const [v] = await db.query<{ id: string; graph: { nodes: Record<string, unknown>[] } }>(`select id, graph from automation_versions`)
      const graph = {
        ...v.graph,
        nodes: v.graph.nodes.map((n) =>
          n.id === "data" ? { ...n, fields: ["email"], email_consent: { ask: "Posso te enviar novidades por e-mail?", yes: "Pode sim", no: "Agora não" } } : n,
        ),
      }
      await db.query(`update automation_versions set graph = $2 where id = $1`, [v.id, JSON.stringify(graph)])
      await hook(comment("c1", "guia"))
      await hook(tap("u1", payloadOf(f.sent[0]), "t1"))
    }
    const quickOf = (m: IgMessage) => ("quick_replies" in m ? (m.quick_replies ?? []) : [])
    const choose = (payload: string, title: string, mid: string) => ({
      object: "instagram",
      entry: [{ id: IG_ID, messaging: [{ sender: { id: "u1" }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, text: title, quick_reply: { payload } } }] }],
    })
    const status = async () => (await db.query<{ email: string | null; email_status: string }>(`select email, email_status from contacts`))[0]

    it("captures the e-mail, asks with two buttons and records an explicit yes before the material", async () => {
      await setup()
      await hook(dm("u1", "meu email é Ana@Mail.com", "d1"))
      expect(await status()).toEqual({ email: "ana@mail.com", email_status: "captured" })
      expect(textOf(f.sent[2])).toBe("Posso te enviar novidades por e-mail?")
      expect(quickOf(f.sent[2]).map((q) => q.title)).toEqual(["Pode sim", "Agora não"])
      expect(f.sent.map(textOf)).not.toContain("Aqui está o material")
      await hook(choose(quickOf(f.sent[2])[0].payload, "Pode sim", "q1"))
      expect(await status()).toEqual({ email: "ana@mail.com", email_status: "opted_in" })
      expect(textOf(f.sent[3])).toBe("Aqui está o material")
    })

    it("a no is recorded and the material still goes out; an unclear answer is asked once more, then counts as no", async () => {
      await setup()
      await hook(dm("u1", "ana@mail.com", "d1"))
      await hook(choose(quickOf(f.sent[2])[1].payload, "Agora não", "q1"))
      expect((await status()).email_status).toBe("declined")
      expect(textOf(f.sent[3])).toBe("Aqui está o material")
    })

    it("unclear answers: asked again once, then taken as no", async () => {
      await setup()
      await hook(dm("u1", "ana@mail.com", "d1"))
      await hook(dm("u1", "hmm depende", "d2"))
      expect(textOf(f.sent[3])).toBe("Posso te enviar novidades por e-mail?")
      await hook(dm("u1", "sei lá", "d3"))
      expect((await status()).email_status).toBe("declined")
      expect(textOf(f.sent[4])).toBe("Aqui está o material")
    })
  })

  it("the database keeps the e-mail status: a new address resets an agreement, an unsubscribe stays", async () => {
    const [c] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid) values ($1, 'z1') returning id`, [accountId])
    const [fld] = await db.query<{ id: string }>(`insert into custom_fields (ig_account_id, key, label, type) values ($1, 'email', 'E-mail', 'email') returning id`, [accountId])
    const st = async () => (await db.query<{ email: string | null; email_status: string }>(`select email, email_status from contacts where id = $1`, [c.id]))[0]
    expect(await st()).toEqual({ email: null, email_status: "none" })
    await db.query(`insert into contact_field_values (contact_id, field_id, value) values ($1, $2, 'a@x.com')`, [c.id, fld.id])
    expect(await st()).toEqual({ email: "a@x.com", email_status: "captured" })
    await db.query(`update contacts set email_status = 'opted_in' where id = $1`, [c.id])
    await db.query(`update contact_field_values set value = 'a@x.com' where contact_id = $1`, [c.id])
    expect((await st()).email_status).toBe("opted_in")
    await db.query(`update contact_field_values set value = 'b@x.com' where contact_id = $1`, [c.id])
    expect(await st()).toEqual({ email: "b@x.com", email_status: "captured" })
    await db.query(`update contacts set email_status = 'unsubscribed' where id = $1`, [c.id])
    await db.query(`update contact_field_values set value = 'c@x.com' where contact_id = $1`, [c.id])
    expect(await st()).toEqual({ email: "c@x.com", email_status: "unsubscribed" })
  })

  it("data the contact already gave is not asked again", async () => {
    expect((await saveAutomation(db, userId, null, wizard(accountId), true, "pt")).ok).toBe(true)
    await hook(comment("c1", "guia"))
    // the contact already exists: fill the data before the tap
    const [c] = await db.query<{ id: string }>(`select id from contacts`)
    await db.query(`insert into custom_fields (ig_account_id, key, label) values ($1, 'nome', 'Nome'), ($1, 'telefone', 'Telefone') on conflict do nothing`, [
      accountId,
    ])
    await db.query(
      `insert into contact_field_values (contact_id, field_id, value) select $1, id, case key when 'nome' then 'Ana' else '11912345678' end
       from custom_fields where ig_account_id = $2 and key in ('nome', 'telefone')`,
      [c.id, accountId],
    )
    await hook(tap("u1", payloadOf(f.sent[0]), "t1"))
    expect(textOf(f.sent[1])).toBe("Aqui está o material")
  })

  it("another contact's answer does not move this one's flow", async () => {
    await start()
    await hook(dm("u2", "Maria 11987654321", "d1"))
    expect(f.sent).toHaveLength(2)
    const [run] = await db.query<{ status: string }>(`select status from flow_runs`)
    expect(run.status).toBe("waiting")
  })
})
