import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import type { InstagramClient } from "../instagram"
import { ingest, toIngestItems } from "../engine/ingest"
import { processPending, type EngineDeps } from "../engine/engine"
import { defaultWizard } from "@/lib/wizard"
import { saveAutomation } from "../automations"
import type { AiClient, ChatMessage } from "./openrouter"
import { saveAiSettings, saveApiKey, setAiEnabled, setAnswerComments } from "./settings"
import { COMMENT_DM_INVITE, publicText, runCommentReplies } from "./comments"

const KEY = randomBytes(32).toString("base64")
const IG_ID = "17841400000000077"
const MIN = 60_000

describe("the agent answers any comment", () => {
  let db: Db
  let userId: string
  let accountId: string
  let replies: { commentId: string; text: string }[]
  let calls: ChatMessage[][]
  let answer: string
  let clock: number
  let deps: EngineDeps
  let ai: AiClient
  let failReplies: number

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://", url: "" })
    replies = []
    failReplies = 0
    calls = []
    answer = "A receita completa está na legenda! 💛"
    clock = Date.now()
    const ig: InstagramClient = {
      async sendMessage() {
        return { message_id: "m" }
      },
      async replyToComment(_t, commentId, text) {
        if (failReplies > 0) {
          failReplies--
          throw new Error("instagram unavailable")
        }
        replies.push({ commentId, text })
        return { id: `r${replies.length}` }
      },
      async getProfile() {
        return { is_user_follow_business: true }
      },
      async getMedia(_t, id) {
        return { id, timestamp: new Date().toISOString(), caption: "Receita de bolo de cenoura" }
      },
      async listMedia() {
        return { data: [] }
      },
      async getMe() {
        return { user_id: IG_ID, username: "conta" }
      },
      async subscribe() {},
      async refreshToken() {
        return { access_token: "x", expires_in: 1 }
      },
    }
    ai = {
      async chat({ messages, models }) {
        calls.push(messages)
        return { text: answer, model: models[0], promptTokens: 1, completionTokens: 1, costUsd: 0.001 }
      },
      async transcribe() {
        return { text: "", costUsd: 0 }
      },
    }
    deps = { db, ig, ai, encKey: KEY, now: () => new Date(clock) }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash, timezone) values ('dona@x.com', 'x', 'America/Sao_Paulo') returning id`)
    userId = u.id
    ;[{ id: accountId }] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, 'conta', $3, now() + interval '60 days') returning id`,
      [userId, IG_ID, encrypt("tok", KEY)],
    )
    await saveAiSettings(db, userId, {
      model: "provider/model",
      fallbackModel: "",
      assistantName: "",
      businessName: "Conta",
      knowledge: "Receitas no blog.",
      tone: "",
      handoffMessage: "",
      monthlyBudgetUsd: 10,
      maxReplies: 10,
      privacyStrict: true,
    })
    await saveApiKey(db, userId, "sk-or-v1-x", KEY)
    await setAiEnabled(db, userId, true)
  })

  const comment = (id: string, text: string, media = "p1", from = "u1") => ({
    object: "instagram",
    entry: [{ id: IG_ID, changes: [{ field: "comments", value: { id, text, from: { id: from, username: from }, media: { id: media } } }] }],
  })
  const hook = async (body: unknown) => {
    await ingest(db, toIngestItems(body))
    await processPending(deps)
  }
  const later = async (minutes: number) => {
    clock += minutes * MIN
    return runCommentReplies({ ...deps, ai, now: () => new Date(clock) })
  }
  const statusOf = async (commentId: string) =>
    (await db.query<{ ai_reply_status: string | null }>(`select ai_reply_status from comment_events where comment_id = $1`, [commentId]))[0]?.ai_reply_status

  it("a failure is tried again later (5, then 15 min), up to 3 times in all", async () => {
    await setAnswerComments(db, userId, true)
    await hook(comment("c1", "passa a receita?"))
    failReplies = 1
    expect(await later(9)).toBe(0)
    expect(await statusOf("c1")).toBe("pending")
    expect(await later(4)).toBe(0) // not before 5 min
    expect(await later(2)).toBe(1)
    expect(await statusOf("c1")).toBe("sent")

    await hook(comment("c2", "e o forno?", "p2"))
    failReplies = 3
    await later(9)
    await later(6)
    expect(await statusOf("c2")).toBe("pending")
    await later(16)
    expect(await statusOf("c2")).toBe("failed")
    const [e] = await db.query<{ error: { attempts: number } }>(`select error from comment_events where comment_id = 'c2'`)
    expect(e.error.attempts).toBe(3)
    expect(await later(60)).toBe(0)
  })

  it("an answer left half-way (server stopped while sending) is taken up again", async () => {
    await setAnswerComments(db, userId, true)
    await hook(comment("c1", "passa a receita?"))
    await db.query(`update comment_events set ai_reply_status = 'sending', ai_reply_due_at = $1 where comment_id = 'c1'`, [new Date(clock)])
    expect(await later(5)).toBe(0) // still sending for all we know
    expect(await later(6)).toBe(1)
    expect(await statusOf("c1")).toBe("sent")
    expect(replies).toHaveLength(1)
  })

  it("is off by default: a comment without a keyword is left alone", async () => {
    await hook(comment("c1", "como faz?"))
    expect(await statusOf("c1")).toBeNull()
    expect(await later(20)).toBe(0)
  })

  it("on: waits a few minutes, then answers in public about the subject, using the post's caption", async () => {
    await setAnswerComments(db, userId, true)
    await hook(comment("c1", "passa a receita?"))
    expect(await statusOf("c1")).toBe("pending")
    expect(await later(2)).toBe(0) // never right away
    expect(await later(7)).toBe(1)
    expect(replies).toEqual([{ commentId: "c1", text: "A receita completa está na legenda! 💛" }])
    expect(await statusOf("c1")).toBe("sent")
    const system = calls[0][0].content
    expect(system).toContain("COMENTÁRIO PÚBLICO")
    expect(system).toContain("Receita de bolo de cenoura")
    expect(await later(20)).toBe(0) // never twice
  })

  it("once per person per post; another post or another person is answered", async () => {
    await setAnswerComments(db, userId, true)
    await hook(comment("c1", "amei"))
    await hook(comment("c2", "e a receita?"))
    await hook(comment("c3", "lindo", "p2"))
    await hook(comment("c4", "quero", "p1", "u2"))
    expect(await statusOf("c2")).toBe("skipped")
    expect(await later(10)).toBe(3)
    expect(replies.map((r) => r.commentId).sort()).toEqual(["c1", "c3", "c4"])
  })

  it("never our own comments; a person an automation answered on the post is skipped", async () => {
    await setAnswerComments(db, userId, true)
    await hook(comment("c0", "obrigada!", "p1", IG_ID))
    expect(await statusOf("c0")).toBeUndefined()
    const w = { ...defaultWizard(accountId), name: "Guia", scope: "specific" as const, posts: [{ id: "p1" }], include: ["guia"], link: { text: "Aqui", links: [{ title: "Abrir", url: "https://example.com" }] } }
    expect((await saveAutomation(db, userId, null, w, true)).ok).toBe(true)
    await hook(comment("c1", "guia", "p1", "u5"))
    await hook(comment("c2", "valeu", "p1", "u5"))
    expect(await statusOf("c1")).toBeNull()
    expect(await statusOf("c2")).toBe("skipped") // with the reason, so the owner sees why
    expect(await later(20)).toBe(0)
  })

  it("when it does not know, or the answer is risky in public, it invites to the DM", async () => {
    await setAnswerComments(db, userId, true)
    answer = "[HUMANO] Vou chamar a equipe."
    await hook(comment("c1", "vocês fazem entrega?"))
    answer = "Custa só R$ 99!"
    await hook(comment("c2", "quanto custa?", "p2"))
    expect(await later(10)).toBe(2)
    expect(replies.map((r) => r.text)).toEqual([COMMENT_DM_INVITE, COMMENT_DM_INVITE])
    expect(await statusOf("c1")).toBe("team")
  })

  it("turned off while waiting: nothing goes out", async () => {
    await setAnswerComments(db, userId, true)
    await hook(comment("c1", "oi"))
    await setAnswerComments(db, userId, false)
    expect(await later(10)).toBe(0)
    expect(await statusOf("c1")).toBe("skipped")
    expect(replies).toEqual([])
  })

  it("public text guard", () => {
    expect(publicText("Que bom que gostou!")).toBe("Que bom que gostou!")
    expect(publicText("")).toBe(COMMENT_DM_INVITE)
    expect(publicText("Garantimos resultado sem dor")).toBe(COMMENT_DM_INVITE)
    expect(publicText("Veja em www.site.com")).toBe(COMMENT_DM_INVITE)
    expect(publicText("a".repeat(301))).toBe(COMMENT_DM_INVITE)
  })
})
