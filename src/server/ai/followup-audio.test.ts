import { randomBytes } from "node:crypto"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import type { IgMessage, InstagramClient } from "../instagram"
import { ingest, toIngestItems } from "../engine/ingest"
import { processPending, type EngineDeps } from "../engine/engine"
import type { AiClient, ChatMessage } from "./openrouter"
import { saveAiSettings, saveApiKey, saveBehavior, setAiEnabled, getAiSettings } from "./settings"
import { runFollowups, FOLLOWUP_TEXT } from "./followup"
import { AUDIO_ASK_TEXT, metaMediaUrl } from "./audio"
import { aiActiveNow, cleanSchedule, inOfficeHours } from "./schedule"

const KEY = randomBytes(32).toString("base64")
const IG_ID = "17841400000000099"
const H = 3600_000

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

const dm = (from: string, text: string, mid: string) => ({
  object: "instagram",
  entry: [{ id: IG_ID, time: 1, messaging: [{ sender: { id: from }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, text } }] }],
})
const voice = (from: string, mid: string, url = "https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1") => ({
  object: "instagram",
  entry: [{ id: IG_ID, time: 1, messaging: [{ sender: { id: from }, recipient: { id: IG_ID }, timestamp: 1, message: { mid, attachments: [{ type: "audio", payload: { url } }] } }] }],
})
const textOf = (m: IgMessage) => ("attachment" in m ? m.attachment.payload.text : m.text)

const BEHAVIOR = {
  followupEnabled: true,
  followupHours: 4,
  followupMax: 2,
  followupInstruction: "Lembre da avaliação grátis.",
  audioMode: "transcribe" as const,
  schedule: cleanSchedule({ mode: "always" }),
}

describe("follow-up, voice messages and office hours", () => {
  let db: Db
  let ig: ReturnType<typeof fakeIg>
  let calls: ChatMessage[][]
  let transcribed: { format: string; model: string }[]
  let transcript: string | Error
  let ai: AiClient
  let deps: EngineDeps
  let userId: string
  let clock: number

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://", url: "" })
    ig = fakeIg()
    calls = []
    transcribed = []
    transcript = "quanto custa a limpeza?"
    clock = Date.now()
    ai = {
      async chat({ messages, models }) {
        calls.push(messages)
        return { text: "Oi! Ainda posso te ajudar?", model: models[0], promptTokens: 1, completionTokens: 1, costUsd: 0.001 }
      },
      async transcribe({ format, model }) {
        transcribed.push({ format, model })
        if (transcript instanceof Error) throw transcript
        return { text: transcript, costUsd: 0.0005 }
      },
    }
    deps = { db, ig: ig.client, ai, encKey: KEY, now: () => new Date(clock) }
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash, timezone) values ('dona@x.com', 'x', 'America/Sao_Paulo') returning id`)
    userId = u.id
    await db.query(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, 'clinica', $3, now() + interval '60 days')`,
      [userId, IG_ID, encrypt("tok", KEY)],
    )
    await saveAiSettings(db, userId, {
      model: "provider/model",
      fallbackModel: "",
      assistantName: "",
      businessName: "Clínica",
      knowledge: "Limpeza: R$ 150",
      tone: "",
      handoffMessage: "Já chamo a equipe!",
      monthlyBudgetUsd: 10,
      maxReplies: 10,
      privacyStrict: true,
    })
    await saveApiKey(db, userId, "sk-or-v1-x", KEY)
    await setAiEnabled(db, userId, true)
    await saveBehavior(db, userId, undefined, BEHAVIOR)
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mp4" } })),
    )
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  async function hook(body: unknown) {
    await ingest(db, toIngestItems(body))
    await processPending(deps)
  }
  // the reason the person came (the "interesse" field ends up here)
  const withReason = (why = "limpeza") => db.query(`update contacts set source_intent = $1`, [why])
  const follow = () => runFollowups({ db, ig: ig.client, ai, encKey: KEY, now: () => new Date(clock) }, { force: true })

  describe("follow-up", () => {
    it("writes once after the hours without an answer, with the team's instruction", async () => {
      await hook(dm("u1", "quanto custa?", "m1"))
      await withReason()
      expect(ig.sent).toHaveLength(1)
      clock += 3 * H
      expect(await follow()).toBe(0) // too early
      clock += 2 * H
      expect(await follow()).toBe(1)
      expect(ig.sent).toHaveLength(2)
      const last = calls.at(-1)!
      expect(last.at(-1)?.content).toBe(FOLLOWUP_TEXT)
      expect(last[0].content).toContain("Lembre da avaliação grátis.")
      expect(last[0].content).toContain("«limpeza»")
      // only one per conversation window
      clock += 5 * H
      expect(await follow()).toBe(0)
    })

    it("a new message from the person opens a new window, up to the limit per person", async () => {
      await hook(dm("u1", "oi", "m1"))
      await withReason()
      clock += 5 * H
      expect(await follow()).toBe(1)
      await hook(dm("u1", "e o preço?", "m2"))
      // the answer to m2 is stored with the database clock, so move further ahead
      clock += 10 * H
      expect(await follow()).toBe(1)
      await hook(dm("u1", "ok", "m3"))
      clock += 10 * H
      expect(await follow()).toBe(0) // followup_max = 2
    })

    it("never after the 24 h window, nor with the team, nor when turned off", async () => {
      await hook(dm("u1", "oi", "m1"))
      await withReason()
      clock += 23.5 * H
      expect(await follow()).toBe(0)
      clock -= 18 * H
      await db.query(`update contacts set ai_mode = 'human', ai_handoff_at = now()`)
      expect(await follow()).toBe(0)
      await db.query(`update contacts set ai_mode = 'auto'`)
      await saveBehavior(db, userId, undefined, { ...BEHAVIOR, followupEnabled: false })
      expect(await follow()).toBe(0)
      await saveBehavior(db, userId, undefined, BEHAVIOR)
      expect(await follow()).toBe(1)
    })

    it("only for contacts with origin and reason recorded", async () => {
      await hook(dm("u1", "oi", "m1"))
      clock += 5 * H
      expect(await follow()).toBe(0) // origin (DM) but no reason
      await db.query(`update contacts set source_channel = null, source_intent = 'limpeza'`)
      expect(await follow()).toBe(0) // reason but no origin
      await db.query(`update contacts set source_channel = 'instagram_dm', source_intent = '  '`)
      expect(await follow()).toBe(0) // blank reason
      await withReason()
      expect(await follow()).toBe(1)
    })

    it("does nothing when the person answered last", async () => {
      await hook(dm("u1", "oi", "m1"))
      await db.query(`update messages set created_at = now() + interval '1 second' where direction = 'in'`)
      clock += 5 * H
      expect(await follow()).toBe(0)
    })
  })

  describe("voice messages", () => {
    it("transcribes, keeps the transcript and answers it like text", async () => {
      await hook(voice("u1", "a1"))
      expect(transcribed).toEqual([{ format: "m4a", model: "openai/whisper-large-v3" }])
      expect(calls[0].at(-1)?.content).toBe("quanto custa a limpeza?")
      expect(ig.sent).toHaveLength(1)
      const [m] = await db.query<{ body: { transcript?: string } }>(`select body from messages where direction = 'in'`)
      expect(m.body.transcript).toBe("quanto custa a limpeza?")
      const usage = await db.query<{ source: string }>(`select source from ai_usage order by id`)
      expect(usage.map((u) => u.source)).toEqual(["audio", "dm"])
    })

    it("asks the person to write when transcription fails (no credits)", async () => {
      transcript = new Error("402 insufficient credits")
      await hook(voice("u1", "a1"))
      expect(ig.sent.map((s) => textOf(s.message))).toEqual([AUDIO_ASK_TEXT])
      expect(calls).toHaveLength(0)
    })

    it("'ask to write' does not transcribe; 'team' hands over", async () => {
      await saveBehavior(db, userId, undefined, { ...BEHAVIOR, audioMode: "ask_text" })
      await hook(voice("u1", "a1"))
      expect(transcribed).toHaveLength(0)
      expect(ig.sent.map((s) => textOf(s.message))).toEqual([AUDIO_ASK_TEXT])
      await saveBehavior(db, userId, undefined, { ...BEHAVIOR, audioMode: "team" })
      await hook(voice("u2", "a2"))
      expect(textOf(ig.sent[1].message)).toBe("Já chamo a equipe!")
      const [c] = await db.query<{ ai_mode: string; ai_handoff_reason: string }>(`select ai_mode, ai_handoff_reason from contacts where igsid = 'u2'`)
      expect(c).toEqual({ ai_mode: "human", ai_handoff_reason: "audio" })
    })

    it("downloads only from Meta's CDNs", async () => {
      expect(metaMediaUrl("https://lookaside.fbsbx.com/ig_messaging_cdn/?asset_id=1")).not.toBeNull()
      expect(metaMediaUrl("https://scontent.xx.fbcdn.net/v/a.mp4")).not.toBeNull()
      expect(metaMediaUrl("http://lookaside.fbsbx.com/x")).toBeNull()
      expect(metaMediaUrl("https://169.254.169.254/latest")).toBeNull()
      expect(metaMediaUrl("https://fbsbx.com.evil.io/x")).toBeNull()
      await hook(voice("u1", "a1", "https://evil.io/a.mp4"))
      expect(transcribed).toHaveLength(0)
      expect(ig.sent.map((s) => textOf(s.message))).toEqual([AUDIO_ASK_TEXT])
    })
  })

  describe("office hours", () => {
    const sp = "America/Sao_Paulo"
    // 2026-12-02 is a Wednesday; São Paulo is UTC-3
    const at = (iso: string) => new Date(iso)
    it("knows office hours in the owner's time zone, also past midnight", () => {
      const s = cleanSchedule({ mode: "outside", days: [1, 2, 3, 4, 5], start: "08:00", end: "18:00" })
      expect(inOfficeHours(s, at("2026-12-02T12:00:00Z"), sp)).toBe(true) // 09:00 local
      expect(inOfficeHours(s, at("2026-12-02T22:00:00Z"), sp)).toBe(false) // 19:00 local
      expect(inOfficeHours(s, at("2026-12-06T12:00:00Z"), sp)).toBe(false) // Sunday
      expect(aiActiveNow(s, at("2026-12-02T22:00:00Z"), sp)).toBe(true)
      expect(aiActiveNow({ ...s, mode: "inside" }, at("2026-12-02T22:00:00Z"), sp)).toBe(false)
      const night = cleanSchedule({ mode: "inside", days: [5], start: "22:00", end: "02:00" })
      expect(inOfficeHours(night, at("2026-12-05T04:00:00Z"), sp)).toBe(true) // Friday 01:00 → Saturday 01:00 local
      expect(inOfficeHours(night, at("2026-12-05T06:00:00Z"), sp)).toBe(false)
      expect(cleanSchedule({ mode: "x", days: [9, 1], start: "25:00" })).toEqual({ mode: "always", days: [1], start: "08:00", end: "18:00" })
    })

    it("the AI stays quiet outside the agent's hours", async () => {
      await saveBehavior(db, userId, undefined, { ...BEHAVIOR, schedule: cleanSchedule({ mode: "outside", days: [0, 1, 2, 3, 4, 5, 6], start: "00:00", end: "23:59" }) })
      const s = await getAiSettings(db, userId)
      expect(s.schedule.mode).toBe("outside")
      clock = Date.parse("2026-12-02T15:00:00Z") // 12:00 local: office hours → team
      await hook(dm("u1", "oi", "m1"))
      expect(ig.sent).toHaveLength(0)
    })
  })
})
