import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import type { IgMessage, InstagramClient } from "../instagram"
import { ingest, toIngestItems } from "../engine/ingest"
import { processPending, type EngineDeps } from "../engine/engine"
import type { AiClient, ChatMessage } from "./openrouter"
import { saveAiSettings, saveApiKey, setAiEnabled, setAnswerAll } from "./settings"
import { addKeywordTrigger, saveStoryTrigger } from "./triggers"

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
const echo = (to: string, text: string, mid: string) => ({
  object: "instagram",
  entry: [{ id: IG_ID, time: 1, messaging: [{ sender: { id: IG_ID }, recipient: { id: to }, timestamp: 1, message: { mid, text, is_echo: true } }] }],
})
const storyReply = (from: string, text: string, mid: string) => ({
  object: "instagram",
  entry: [
    {
      id: IG_ID,
      time: 1,
      messaging: [
        { sender: { id: from }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, text, reply_to: { story: { id: "st1", url: "https://cdn/x" } } } },
      ],
    },
  ],
})
const mention = (from: string, mid: string) => ({
  object: "instagram",
  entry: [
    {
      id: IG_ID,
      time: 1,
      messaging: [
        { sender: { id: from }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, attachments: [{ type: "story_mention", payload: { url: "https://cdn/y" } }] } },
      ],
    },
  ],
})
const system = (msgs: ChatMessage[]) => msgs[0].content
const buttonsOf = (m: IgMessage) => ("attachment" in m ? m.attachment.payload.buttons : [])
const textOf = (m: IgMessage) => ("attachment" in m ? m.attachment.payload.text : m.text)

describe("AI in direct messages", () => {
  let db: Db
  let ig: ReturnType<typeof fakeIg>
  let ai: ReturnType<typeof fakeAi>
  let deps: EngineDeps
  let userId: string

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ig = fakeIg()
    ai = fakeAi(() => "A limpeza custa R$ 150.")
    deps = { db, ig: ig.client, ai: ai.ai, encKey: KEY }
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
      businessName: "Clínica",
      knowledge: "Limpeza: R$ 150",
      tone: "",
      handoffMessage: "Já chamo a equipe!",
      monthlyBudgetUsd: 10,
      maxReplies: 10,
      privacyStrict: true,
    })
    await saveApiKey(db, userId, "sk-or-v1-x", KEY)
  })

  async function hook(body: unknown) {
    await ingest(db, toIngestItems(body))
    await processPending(deps)
  }
  const contact = async (igsid: string) =>
    (await db.query<{ ai_mode: string; ai_handoff_reason: string | null }>(`select ai_mode, ai_handoff_reason from contacts where igsid = $1`, [igsid]))[0]

  it("does nothing while the AI is off", async () => {
    await hook(dm("u1", "quanto custa a limpeza?", "m1"))
    expect(ig.sent).toHaveLength(0)
    expect(ai.calls).toHaveLength(0)
  })

  it("answers, stores the answer marked as AI and sends the conversation as history", async () => {
    await setAiEnabled(db, userId, true)
    await hook(dm("u1", "oi", "m1"))
    await hook(dm("u1", "quanto custa a limpeza?", "m2"))
    expect(ig.sent.map((s) => textOf(s.message))).toEqual(["A limpeza custa R$ 150.", "A limpeza custa R$ 150."])
    expect(ig.sent[0].to).toEqual({ id: "u1" })
    // second call: system + "oi" + first answer + new question, the question only once
    expect(ai.calls[1].map((m) => m.role)).toEqual(["system", "user", "assistant", "user"])
    expect(ai.calls[1].at(-1)?.content).toBe("quanto custa a limpeza?")
    const out = await db.query<{ ai: boolean; sent_by: string }>(`select ai, sent_by from messages where direction = 'out'`)
    expect(out).toHaveLength(2)
    expect(out.every((m) => m.ai && m.sent_by === "bot")).toBe(true)
  })

  it("hands the conversation to the team and stops answering", async () => {
    await setAiEnabled(db, userId, true)
    await hook(dm("u1", "estou com muita dor", "m1"))
    expect(ig.sent.map((s) => textOf(s.message))).toEqual(["Já chamo a equipe!"])
    expect(await contact("u1")).toEqual({ ai_mode: "human", ai_handoff_reason: "urgent" })
    await hook(dm("u1", "alguém?", "m2"))
    expect(ig.sent).toHaveLength(1)
    expect(ai.calls).toHaveLength(0)
  })

  it("comes back to the AI 24 h after the handoff", async () => {
    await setAiEnabled(db, userId, true)
    await hook(dm("u1", "quero falar com uma pessoa", "m1"))
    await db.query(`update contacts set ai_handoff_at = now() - interval '25 hours'`)
    await hook(dm("u1", "quanto custa a limpeza?", "m2"))
    expect(ig.sent.map((s) => textOf(s.message)).at(-1)).toBe("A limpeza custa R$ 150.")
    expect((await contact("u1")).ai_mode).toBe("auto")
  })

  it("a reply from the Instagram app pauses the AI; our own echoes do not", async () => {
    await setAiEnabled(db, userId, true)
    await hook(dm("u1", "oi", "m1"))
    await hook(echo("u1", "A limpeza custa R$ 150.", "out1")) // echo of the AI answer
    expect((await contact("u1")).ai_mode).toBe("auto")
    await hook(echo("u1", "Oi! Aqui é a Ju, posso te ajudar?", "phone1")) // typed on the phone
    expect(await contact("u1")).toEqual({ ai_mode: "human", ai_handoff_reason: null })
    const human = await db.query<{ sent_by: string }>(`select sent_by from messages where mid = 'phone1'`)
    expect(human).toEqual([{ sent_by: "human" }])
    await hook(dm("u1", "quanto custa?", "m2"))
    expect(ig.sent).toHaveLength(1)
  })

  it("an AI failure leaves the conversation to the team without sending anything", async () => {
    await setAiEnabled(db, userId, true)
    deps.ai = {
      async chat() {
        throw new Error("boom")
      },
    }
    await hook(dm("u1", "quanto custa a limpeza?", "m1"))
    expect(ig.sent).toHaveLength(0)
    expect(await contact("u1")).toEqual({ ai_mode: "human", ai_handoff_reason: "error" })
    // the patient's message is kept in the inbox
    expect(await db.query(`select 1 from messages where mid = 'm1'`)).toHaveLength(1)
  })

  it("without a key it stays quiet", async () => {
    await setAiEnabled(db, userId, true)
    await saveApiKey(db, userId, "", KEY)
    await hook(dm("u1", "quanto custa a limpeza?", "m1"))
    expect(ig.sent).toHaveLength(0)
    expect((await contact("u1")).ai_mode).toBe("auto")
  })
  it("a DM keyword sends the team's instruction to the AI and its link as a button", async () => {
    await setAiEnabled(db, userId, true)
    await addKeywordTrigger(db, userId, { keywords: ["Preço", "valor"], instruction: "Fale da avaliação grátis.", linkTitle: "Ver preços", linkUrl: "https://clinica.com/precos" })
    await hook(dm("u1", "qual o PREÇO?", "m1"))
    expect(system(ai.calls[0])).toContain("Fale da avaliação grátis.")
    expect(system(ai.calls[0])).toContain("«Ver preços»")
    expect(buttonsOf(ig.sent[0].message)).toEqual([{ type: "web_url", title: "Ver preços", url: "https://clinica.com/precos" }])
    expect(await db.query(`select 1 from ai_trigger_hits`)).toHaveLength(1)
    // a message without the keyword: normal answer, no button
    await hook(dm("u1", "e o endereço?", "m2"))
    expect(system(ai.calls[1])).not.toContain("Fale da avaliação grátis.")
    expect("attachment" in ig.sent[1].message).toBe(false)
  })

  it("a story reply is stored as such and the AI knows it is about a story", async () => {
    await setAiEnabled(db, userId, true)
    await hook(storyReply("u1", "que lindo! quanto custa?", "m1"))
    const [m] = await db.query<{ kind: string }>(`select kind from messages where mid = 'm1'`)
    expect(m.kind).toBe("story_reply")
    expect(system(ai.calls[0])).toContain("respondeu a um story")
    await saveStoryTrigger(db, userId, "story_reply", { enabled: true, instruction: "Convide para a aula aberta." })
    await hook(storyReply("u1", "eu quero", "m2"))
    expect(system(ai.calls[1])).toContain("Convide para a aula aberta.")
  })

  it("a story mention is answered only when turned on, once a day per person", async () => {
    await setAiEnabled(db, userId, true)
    await hook(mention("u1", "m1"))
    expect(ai.calls).toHaveLength(0)
    expect((await db.query<{ kind: string }>(`select kind from messages where mid = 'm1'`))[0].kind).toBe("story_mention")
    await saveStoryTrigger(db, userId, "story_mention", { enabled: true, instruction: "Agradeça e ofereça 10% na avaliação." })
    await hook(mention("u1", "m2"))
    expect(ai.calls).toHaveLength(1)
    expect(ai.calls[0].at(-1)?.content).toContain("marcou a clínica")
    expect(system(ai.calls[0])).toContain("Agradeça e ofereça 10% na avaliação.")
    await hook(mention("u1", "m3"))
    expect(ai.calls).toHaveLength(1)
    await db.query(`update ai_trigger_hits set created_at = now() - interval '25 hours'`)
    await hook(mention("u1", "m4"))
    expect(ai.calls).toHaveLength(2)
  })

  it("'only triggers' answers keywords and keeps that conversation going, nothing else", async () => {
    await setAiEnabled(db, userId, true)
    await setAnswerAll(db, userId, false)
    await addKeywordTrigger(db, userId, { keywords: ["curso"], instruction: "Fale das turmas." })
    await hook(dm("u1", "oi", "m1"))
    expect(ai.calls).toHaveLength(0)
    await hook(dm("u2", "quero o curso", "m2"))
    await hook(dm("u2", "e quando começa?", "m3"))
    expect(ai.calls).toHaveLength(2)
  })

  it("a photo without text is stored as a file and the AI stays quiet", async () => {
    await setAiEnabled(db, userId, true)
    await hook({
      object: "instagram",
      entry: [{ id: IG_ID, time: 1, messaging: [{ sender: { id: "u1" }, recipient: { id: IG_ID }, timestamp: 1, message: { mid: "p1", attachments: [{ type: "image", payload: { url: "https://cdn/p" } }] } }] }],
    })
    expect((await db.query<{ kind: string }>(`select kind from messages where mid = 'p1'`))[0].kind).toBe("media")
    expect(ai.calls).toHaveLength(0)
  })
})
