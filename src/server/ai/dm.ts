// The AI in real conversations. Called by the engine for each text DM that arrives
// and for each "echo", the copy Meta sends of every message the business sends.
//
//   DM → AI on? conversation not with a person? no automation in progress? → answer
//   answer with [HUMANO] or a rule → send the notice and leave the conversation to the team
//   echo of a message nobody sent from FChat → someone answered from the Instagram or
//   Facebook app: the AI pauses in that conversation too
//
// A conversation with the team goes back to the AI 24 h after the last time a person
// wrote in it, so a forgotten one does not stay without an answer forever.

import type { Db } from "../db"
import type { IgRecipient, InstagramClient } from "../instagram"
import type { AiClient } from "./openrouter"
import { handoffText, runTurn } from "./assistant"
import { AUDIO_ASK_TEXT, saveTranscript, transcribeVoice } from "./audio"
import { aiActiveNow } from "./schedule"
import { bodyText, HISTORY_LIMIT, type HistoryItem } from "./prompt"
import { getAiSettings, type AiSettings } from "./settings"
import { accountAgent } from "./agents"
import {
  applyContactData,
  contactState,
  DEFAULT_WHATSAPP_BUTTON,
  validWhatsappNumber,
  whatsappLink,
  whatsappMessage,
  type ContactData,
  type ContactState,
} from "./contact-data"
import type { IgMessage } from "../instagram"
import { matchedKeyword, recordDmKeyword } from "../contact-origin"
import { allowedNow, listTriggers, MENTION_TEXT, pickTrigger, recordHit, situation, validLink, type InboundKind } from "./triggers"

export const HUMAN_PAUSE_MS = 24 * 3600_000

export type DmDeps = {
  db: Db
  ig: InstagramClient
  ai: AiClient
  encKey: string
  now?: () => Date
  log?: (msg: string, data?: unknown) => void
}

type Account = { id: string; ig_user_id: string; user_id: string }
type ContactRow = { id: string; igsid: string; ai_mode: "auto" | "human"; ai_handoff_at: Date | null; blocked: boolean }

/**
 * Answers a patient's DM with the AI, if it applies. Never throws: an AI problem must not lose the message.
 * `kind` says whether the message is a reply to a story or a mention in one (see triggers.ts).
 */
export async function answerDm(
  deps: DmDeps,
  account: Account,
  token: string,
  contactId: string,
  received: string,
  kind: InboundKind = "text",
  opts: { audioUrl?: string } = {},
): Promise<void> {
  const { db } = deps
  const now = (deps.now ?? (() => new Date()))()
  let text = received
  try {
    if (!text.trim() && kind !== "story_mention" && !opts.audioUrl) return
    // the agent of this account answers; an account with no agent has no AI
    const agentId = await accountAgent(db, account.id)
    if (!agentId) return
    const settings = await getAiSettings(db, account.user_id, agentId)
    if (!settings.enabled) return
    // office hours: outside the agent's hours the team answers
    if (settings.schedule.mode !== "always" && !aiActiveNow(settings.schedule, now, await userTimezone(db, account.user_id))) return

    const [c] = await db.query<ContactRow>(`select id, igsid, ai_mode, ai_handoff_at, blocked from contacts where id = $1`, [contactId])
    if (!c || c.blocked) return
    if (c.ai_mode === "human") {
      if (c.ai_handoff_at && now.getTime() - c.ai_handoff_at.getTime() < HUMAN_PAUSE_MS) return
      await db.query(`update contacts set ai_mode = 'auto', ai_handoff_reason = null where id = $1`, [c.id])
    }
    // an automation is talking to this person (buttons, follow check...): it has priority
    const [run] = await db.query(`select 1 from flow_runs where contact_id = $1 and status in ('running','waiting') limit 1`, [c.id])
    if (run) return

    // a voice message: transcribed and answered like text, or the person is asked to write
    if (opts.audioUrl) {
      if (!settings.answerAll && !(await aiTalkedRecently(db, c.id, now)) && settings.audioMode !== "transcribe") return
      if (settings.audioMode === "team") {
        await sendAi(deps, account, token, c, handoffText(settings), [], agentId)
        await db.query(`update contacts set ai_mode = 'human', ai_handoff_reason = 'audio', ai_handoff_at = now() where id = $1`, [c.id])
        return
      }
      const said =
        settings.audioMode === "transcribe"
          ? await transcribeVoice({ ...deps, log: deps.log }, { userId: account.user_id, agentId, contactId: c.id, url: opts.audioUrl })
          : null
      if (!said) {
        if (!settings.answerAll && !(await aiTalkedRecently(db, c.id, now))) return
        await sendAi(deps, account, token, c, AUDIO_ASK_TEXT, [], agentId)
        return
      }
      await saveTranscript(db, c.id, said)
      text = said
    }

    // a keyword or a story: the team's instruction for that case goes to the AI
    let trigger = pickTrigger(await listTriggers(db, account.user_id, agentId), kind, text)
    if (trigger && !(await allowedNow(db, trigger, c.id, now))) trigger = null
    // a mention has no text: it is answered only when the team turned that case on
    if (kind === "story_mention" && !trigger) return
    // "only triggers": other messages are answered only inside a conversation the AI is already having
    if (!settings.answerAll && !trigger && !(await aiTalkedRecently(db, c.id, now))) return
    const question = kind === "story_mention" ? MENTION_TEXT : text

    const history = await loadHistory(db, c.id)
    // the message that just arrived is already stored: it goes as the question, not as history
    if (history.at(-1)?.direction === "in" && history.at(-1)?.text === text) history.pop()

    const state = settings.fillContacts || validWhatsappNumber(settings.whatsappNumber) ? await contactState(db, c.id, account.id) : null
    const r = await runTurn(
      { db, ai: deps.ai, encKey: deps.encKey, now: deps.now },
      {
        userId: account.user_id,
        agentId,
        contactId: c.id,
        source: "dm",
        history,
        text: question,
        situation: situation(kind, trigger),
        contact: state
          ? { fields: state.fields, tags: state.tags.map((t) => t.name), accountTags: state.accountTags }
          : undefined,
      },
    )
    if (r.kind === "unavailable") {
      deps.log?.("ai unavailable", { why: r.why })
      return
    }
    if (r.data) {
      const inbound = [...history.filter((h) => h.direction === "in").map((h) => h.text), text].join("\n")
      const written = await applyContactData(db, { id: c.id, accountId: account.id }, r.data, inbound).catch((e) => {
        deps.log?.("ai contact data failed", { contact: c.id, error: String(e) })
        return null
      })
      if (written && (written.fields.length || written.tags.length)) deps.log?.("ai filled contact", { contact: c.id, ...written })
    }
    const buttons: { title: string; url: string }[] = []
    if (trigger?.linkUrl && trigger.linkTitle && validLink(trigger.linkUrl) && r.kind === "reply") {
      buttons.push({ title: trigger.linkTitle.slice(0, 20), url: trigger.linkUrl })
    }
    if (r.whatsapp && validWhatsappNumber(settings.whatsappNumber)) {
      buttons.push(await whatsappButton(db, settings, c.id, account, r.data ?? null, state))
    }
    await sendAi(deps, account, token, c, r.text, buttons, agentId)
    if (trigger) await recordHit(db, trigger.id, c.id)
    if (trigger?.kind === "keyword") await recordDmKeyword(db, c.id, matchedKeyword(trigger.keywords, text))
    if (r.kind === "handoff") {
      await db.query(`update contacts set ai_mode = 'human', ai_handoff_reason = $2, ai_handoff_at = now() where id = $1`, [c.id, r.reason])
      deps.log?.("ai handoff", { contact: c.id, reason: r.reason })
    }
  } catch (e) {
    deps.log?.("ai failed", { contact: contactId, error: String(e) })
    // the team sees it in the inbox; nothing was sent to the patient
    await db
      .query(`update contacts set ai_mode = 'human', ai_handoff_reason = 'error', ai_handoff_at = now() where id = $1`, [contactId])
      .catch(() => {})
  }
}

/** Default text over the button when the model wrote nothing. */
export const WHATSAPP_INVITE = "Para continuar, é só tocar no botão abaixo e falar com a nossa equipe pelo WhatsApp 😊"

/** Whether the AI wrote to this person in the last 24 h: the conversation it is having goes on. */
async function aiTalkedRecently(db: Db, contactId: string, now: Date): Promise<boolean> {
  const rows = await db.query(`select 1 from messages where contact_id = $1 and direction = 'out' and ai and created_at > $2 limit 1`, [
    contactId,
    new Date(now.getTime() - 24 * 3600_000),
  ])
  return rows.length > 0
}

export async function sendAi(
  deps: DmDeps,
  account: Account,
  token: string,
  c: ContactRow,
  text: string,
  buttons: { title: string; url: string }[],
  agentId: string,
) {
  const whatsapp = buttons.some((b) => b.url.startsWith("https://wa.me/"))
  const message: IgMessage = buttons.length
    ? {
        attachment: {
          type: "template",
          payload: {
            template_type: "button",
            text: (text.trim() || WHATSAPP_INVITE).slice(0, 640),
            buttons: buttons.slice(0, 3).map((b) => ({ type: "web_url" as const, ...b })),
          },
        },
      }
    : { text: text.slice(0, 1000) }
  const recipient: IgRecipient = { id: c.igsid }
  const res = await deps.ig.sendMessage(token, account.ig_user_id, recipient, message)
  await deps.db.query(
    `insert into messages (contact_id, direction, mid, kind, body, sent_by, ai, ai_agent_id) values ($1, 'out', $2, $3, $4, 'bot', true, $5)
     on conflict do nothing`,
    [c.id, res.message_id ?? null, buttons.length ? "template" : "text", JSON.stringify(message), agentId],
  )
  await deps.db.query(`update contacts set last_message_at = now()${whatsapp ? ", whatsapp_sent_at = now()" : ""} where id = $1`, [c.id])
}

/** The button that opens the clinic's WhatsApp with a message carrying what the person wants. */
export async function whatsappButton(
  db: Db,
  s: AiSettings,
  contactId: string,
  account: Account,
  data: ContactData | null,
  before: ContactState | null,
): Promise<{ title: string; url: string }> {
  // what is saved now (after this answer's data) wins over the model's raw guess
  const after = await contactState(db, contactId, account.id).catch(() => before)
  const value = (key: string) => after?.fields.find((f) => f.key === key)?.value ?? null
  const [acc] = await db.query<{ platform: string | null }>(`select platform from ig_accounts where id = $1`, [account.id]).catch(() => [])
  const message = whatsappMessage(s.whatsappMessage, {
    nome: value("nome"),
    interesse: value("interesse") ?? data?.fields.interesse ?? null,
    telefone: value("telefone"),
    resumo: data?.summary || after?.summary || null,
    canal: acc?.platform === "facebook" ? "Facebook" : acc?.platform === "whatsapp" ? "WhatsApp" : "Instagram",
  })
  return { title: (s.whatsappButton.trim() || DEFAULT_WHATSAPP_BUTTON).slice(0, 20), url: whatsappLink(s.whatsappNumber, message) }
}

/** The last messages of the conversation, oldest first. */
export async function loadHistory(db: Db, contactId: string): Promise<HistoryItem[]> {
  const rows = await db.query<{ direction: "in" | "out"; body: unknown; sent_by: string | null; ai: boolean }>(
    `select direction, body, sent_by, ai from messages where contact_id = $1 and error is null and kind <> 'note'
     order by created_at desc limit $2`,
    [contactId, HISTORY_LIMIT + 4],
  )
  return rows.reverse().map((m) => ({
    direction: m.direction,
    text: bodyText(m.body),
    byAi: m.ai,
    byHuman: m.direction === "out" && m.sent_by === "human",
  }))
}

type EchoEvent = { recipient?: { id?: string }; message?: { mid?: string; text?: string } }

/**
 * An echo: a message the business sent. If FChat sent it, it is already stored and is
 * ignored. If not, someone answered from the Instagram or Facebook app: it is stored
 * in the inbox and the AI leaves that conversation to the team.
 */
export async function onEcho(db: Db, account: { id: string }, m: EchoEvent): Promise<void> {
  const igsid = m.recipient?.id
  const mid = m.message?.mid
  if (!igsid || !mid) return
  const [c] = await db.query<{ id: string }>(`select id from contacts where ig_account_id = $1 and igsid = $2`, [account.id, igsid])
  if (!c) return
  if ((await db.query(`select 1 from messages where mid = $1`, [mid])).length) return
  const text = m.message?.text ?? ""
  // our own send whose mid was not saved yet: same text to the same person a moment ago
  const recent = await db.query(
    `select 1 from messages where contact_id = $1 and direction = 'out' and created_at > now() - interval '2 minutes'
     and (body->>'text' = $2 or body->'attachment'->'payload'->>'text' = $2) limit 1`,
    [c.id, text],
  )
  if (recent.length) return
  await db.query(
    `insert into messages (contact_id, direction, mid, kind, body, sent_by) values ($1, 'out', $2, $3, $4, 'human') on conflict do nothing`,
    [c.id, mid, text ? "text" : "media", JSON.stringify({ text })],
  )
  await db.query(
    `update contacts set ai_mode = 'human', ai_handoff_reason = null, ai_handoff_at = now(), last_message_at = now() where id = $1`,
    [c.id],
  )
}

export async function userTimezone(db: Db, userId: string): Promise<string> {
  const [u] = await db.query<{ timezone: string }>(`select timezone from users where id = $1`, [userId])
  return u?.timezone || "America/Sao_Paulo"
}
