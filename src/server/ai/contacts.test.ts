import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import type { IgMessage, InstagramClient } from "../instagram"
import { ingest, toIngestItems } from "../engine/ingest"
import { processPending, type EngineDeps } from "../engine/engine"
import type { AiClient, ChatMessage } from "./openrouter"
import { saveAiSettings, saveApiKey, setAiEnabled } from "./settings"
import { extractData, normalizeData, plausible, whatsappMessage } from "./contact-data"
import { addContactTag, listContactsWithData, removeContactTag, renameUserTag, setContactField } from "../contact-fields"

const KEY = randomBytes(32).toString("base64")
const IG_ID = "17841400000000077"

function fakeIg() {
  const sent: { to: unknown; message: IgMessage }[] = []
  const client: InstagramClient = {
    async sendMessage(_t, _i, to, message) {
      sent.push({ to, message })
      return { message_id: `out${sent.length}` }
    },
    async replyToComment() {
      return { id: "r" }
    },
    async getProfile() {
      return { is_user_follow_business: true }
    },
    async getMedia(_t, id) {
      return { id, timestamp: new Date().toISOString() }
    },
    async listMedia() {
      return { data: [] }
    },
    async getMe() {
      return { user_id: IG_ID, username: "clinica" }
    },
    async subscribe() {},
    async refreshToken() {
      return { access_token: "x", expires_in: 1 }
    },
  }
  return { client, sent }
}

function fakeAi(answer: (msgs: ChatMessage[]) => string) {
  const calls: ChatMessage[][] = []
  const ai: AiClient = {
    async chat({ messages, models }) {
      calls.push(messages)
      return { text: answer(messages), model: models[0], promptTokens: 1, completionTokens: 1, costUsd: 0.001 }
    },
  }
  return { ai, calls }
}

const dm = (from: string, text: string, mid: string) => ({
  object: "instagram",
  entry: [{ id: IG_ID, time: 1, messaging: [{ sender: { id: from }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, text } }] }],
})
const textOf = (m: IgMessage) => ("attachment" in m ? m.attachment.payload.text : m.text)


describe("contact data from the model's answer", () => {
  it("splits the hidden line and accepts flat or nested JSON", () => {
    const r = extractData('Oi Maria! A turma começa dia 10.\n[DADOS] {"campos":{"nome":"Maria","telefone":null},"etiquetas":["Aluna Toxina!"],"resumo":"Quero a turma de janeiro."}')
    expect(r.text).toBe("Oi Maria! A turma começa dia 10.")
    expect(r.data).toEqual({ fields: { nome: "Maria" }, tags: ["aluna toxina"], summary: "Quero a turma de janeiro." })
    expect(normalizeData({ nome: "Ana", Interesse: "lentes", tags: "paciente lentes, paciente lentes" })).toEqual({
      fields: { nome: "Ana", interesse: "lentes" },
      tags: ["paciente lentes"],
      summary: "",
    })
  })

  it("never leaks a broken data line to the patient", () => {
    expect(extractData("Claro! [DADOS] {quebrado")).toEqual({ text: "Claro!", data: null })
  })

  it("only trusts a phone or name the person actually wrote", () => {
    const tel = { key: "telefone", label: "Telefone", type: "text" }
    const nome = { key: "nome", label: "Nome", type: "text" }
    expect(plausible(tel, "(11) 98888-7777", "meu zap é 11 98888 7777")).toBe(true)
    expect(plausible(tel, "11 91234-5678", "me chama no zap")).toBe(false)
    expect(plausible(nome, "Júlia", "aqui é a julia")).toBe(true)
    expect(plausible(nome, "Fernanda", "oi, quero saber do curso")).toBe(false)
  })

  it("builds the WhatsApp message, default or from a template", () => {
    expect(whatsappMessage("", { nome: "Maria", interesse: "curso de toxina", resumo: "Quero a turma de janeiro." })).toBe(
      "Olá! Vim pelo Instagram. Meu nome é Maria. Tenho interesse em: curso de toxina. Quero a turma de janeiro.",
    )
    expect(whatsappMessage("Oi, sou {nome} ({interesse})", { nome: "Ana" })).toBe("Oi, sou Ana ()")
  })
})

describe("the AI fills the contact and hands over to WhatsApp", () => {
  let db: Db
  let ig: ReturnType<typeof fakeIg>
  let deps: EngineDeps
  let userId: string
  let answer: string

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ig = fakeIg()
    answer = ""
    deps = { db, ig: ig.client, ai: fakeAi(() => answer).ai, encKey: KEY }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    await db.query(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
       values ($1, $2, 'clinica', $3, now() + interval '60 days')`,
      [userId, IG_ID, encrypt("tok", KEY)],
    )
    await saveAiSettings(db, userId, {
      model: "provider/model",
      fallbackModel: "",
      assistantName: "Sofia",
      businessName: "Sares",
      knowledge: "Curso de toxina: turma em janeiro",
      tone: "",
      handoffMessage: "Já chamo a equipe!",
      monthlyBudgetUsd: 10,
      maxReplies: 10,
      privacyStrict: true,
      whatsappNumber: "+55 (11) 99999-0000",
    })
    await saveApiKey(db, userId, "sk-or-v1-x", KEY)
    await setAiEnabled(db, userId, true)
  })

  async function hook(body: unknown) {
    await ingest(db, toIngestItems(body))
    await processPending(deps)
  }
  const fields = async () => (await listContactsWithData(db, userId))[0]

  it("saves name, phone, interest, tags and summary; the patient never sees the data line", async () => {
    answer = 'Prazer, Maria! A turma é em janeiro.\n[DADOS] {"campos":{"nome":"Maria","telefone":"11 98888-7777","interesse":"curso de toxina"},"etiquetas":["aluna toxina"],"resumo":"Quero a turma de janeiro."}'
    await hook(dm("u1", "oi, sou a Maria, meu zap é 11 98888-7777, quero o curso de toxina", "m1"))
    expect(ig.sent.map((s) => textOf(s.message))).toEqual(["Prazer, Maria! A turma é em janeiro."])
    const c = await fields()
    expect(c.fields).toEqual({ nome: "Maria", telefone: "11 98888-7777", interesse: "curso de toxina" })
    expect(c.tags).toEqual(["aluna toxina"])
    expect(c.ai_summary).toBe("Quero a turma de janeiro.")
    const stored = await db.query<{ body: { text: string } }>(`select body from messages where direction = 'out'`)
    expect(stored[0].body.text).not.toContain("DADOS")
  })

  it("rejects an invented phone and keeps what a person typed", async () => {
    answer = 'Certo!\n[DADOS] {"campos":{"nome":"Maria","telefone":"11 91234-5678"}}'
    await hook(dm("u1", "oi, sou a Maria", "m1"))
    expect((await fields()).fields).toEqual({ nome: "Maria" })
    const c = await fields()
    await setContactField(db, userId, c.id, "nome", "Maria Souza")
    answer = 'Certo!\n[DADOS] {"campos":{"nome":"Mari"}}'
    await hook(dm("u1", "pode me chamar de mari", "m2"))
    expect((await fields()).fields.nome).toBe("Maria Souza")
  })

  it("a tag a person removed does not come back; renaming merges tags", async () => {
    answer = 'Ok!\n[DADOS] {"etiquetas":["paciente labios"]}'
    await hook(dm("u1", "quero fazer lábios", "m1"))
    const c = await fields()
    await removeContactTag(db, userId, c.id, "paciente labios")
    await hook(dm("u1", "e quanto custa?", "m2"))
    expect((await fields()).tags).toEqual([])
    await addContactTag(db, userId, c.id, "paciente lábios")
    await addContactTag(db, userId, c.id, "vip")
    await renameUserTag(db, userId, "vip", "paciente lábios")
    expect((await fields()).tags).toEqual(["paciente lábios"])
  })

  it("sends the WhatsApp button with a ready message and the summary", async () => {
    answer = 'Perfeito, Maria! Toque no botão para garantir sua vaga. [WHATSAPP]\n[DADOS] {"campos":{"nome":"Maria","interesse":"curso de toxina"},"etiquetas":["aluna toxina"],"resumo":"Quero garantir vaga na turma de janeiro."}'
    await hook(dm("u1", "sou a Maria, quero me matricular no curso de toxina", "m1"))
    const m = ig.sent[0].message
    if (!("attachment" in m)) throw new Error("expected a button")
    expect(m.attachment.payload.text).toBe("Perfeito, Maria! Toque no botão para garantir sua vaga.")
    const b = m.attachment.payload.buttons[0]
    if (b.type !== "web_url") throw new Error("expected a link")
    expect(b.title).toBe("Chamar no WhatsApp")
    const url = new URL(b.url)
    expect(url.origin + url.pathname).toBe("https://wa.me/5511999990000")
    expect(url.searchParams.get("text")).toBe(
      "Olá! Vim pelo Instagram. Meu nome é Maria. Tenho interesse em: curso de toxina. Quero garantir vaga na turma de janeiro.",
    )
    expect((await fields()).whatsapp_sent_at).not.toBeNull()
  })

  it("asking for a person sends the notice with the WhatsApp button, without calling the model", async () => {
    await hook(dm("u1", "quero falar com a secretária", "m1"))
    const m = ig.sent[0].message
    expect("attachment" in m && m.attachment.payload.text).toBe("Já chamo a equipe!")
  })

  it("without a WhatsApp number the marker is dropped and plain text goes out", async () => {
    await db.query(`update ai_settings set whatsapp_number = ''`)
    answer = "Toque no botão! [WHATSAPP]"
    await hook(dm("u1", "quero agendar", "m1"))
    expect(ig.sent[0].message).toEqual({ text: "Toque no botão!" })
  })

  it("tells the model the fields, the known data and the WhatsApp rule", async () => {
    const calls: ChatMessage[][] = []
    deps.ai = {
      async chat({ messages, models }) {
        calls.push(messages)
        return { text: "Oi!", model: models[0], promptTokens: 1, completionTokens: 1, costUsd: 0 }
      },
    }
    await hook(dm("u1", "oi", "m1"))
    const system = calls[0][0].content
    expect(system).toContain("[DADOS]")
    expect(system).toContain("telefone (Telefone)")
    expect(system).toContain("[WHATSAPP]")
  })
})
