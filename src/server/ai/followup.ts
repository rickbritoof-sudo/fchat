// Follow-up: when a person stops answering the AI, it writes once more before Meta's
// 24 h window closes (after that, a business may no longer message them). At most one
// per conversation window and `followup_max` per person, only while the agent is on,
// inside its hours, and the conversation is not with the team or an automation.
// Only for contacts whose origin (source_channel) and reason (source_intent, the
// "interesse" field) are recorded: without knowing why the person came, nothing is sent.
//
// It runs in every worker cycle (each webhook, the cron, or every 2 s on a server),
// at most once every few minutes.

import type { Db } from "../db"
import { decrypt } from "../crypto"
import type { InstagramClient } from "../instagram"
import type { AiClient } from "./openrouter"
import { runTurn } from "./assistant"
import { loadHistory, sendAi, userTimezone, whatsappButton } from "./dm"
import { getAiSettings } from "./settings"
import { aiActiveNow, cleanSchedule } from "./schedule"
import { validWhatsappNumber } from "./contact-data"

/** Margin before the 24 h window closes: never later than this after the person's last message. */
export const FOLLOWUP_DEADLINE_H = 23
const EVERY_MS = 5 * 60_000
const BATCH = 20

/** What the AI receives in place of a message. */
export const FOLLOWUP_TEXT = "(A pessoa não respondeu à sua última mensagem.)"

export const followupSituation = (hours: number, instruction: string, reason = "") => ({
  what: [
    `A pessoa parou de responder há mais de ${hours} h. Escreva UMA mensagem curta e gentil para retomar a conversa, sem repetir o que já disse e sem pressionar. Se fizer sentido, ofereça o próximo passo (agendar, tirar uma dúvida).`,
    reason ? `Ela veio por causa de: «${reason.slice(0, 200)}». Retome por esse assunto.` : "",
  ]
    .filter(Boolean)
    .join("\n"),
  instruction: instruction.trim(),
  link: "",
})

export type FollowupDeps = {
  db: Db
  ig: InstagramClient
  fb?: InstagramClient
  igfb?: InstagramClient
  wa?: InstagramClient
  ai: AiClient
  encKey: string
  now?: () => Date
  log?: (msg: string, data?: unknown) => void
}

type Candidate = {
  id: string
  igsid: string
  account_id: string
  ig_user_id: string
  user_id: string
  platform: "instagram" | "facebook" | "instagram_fb" | "whatsapp"
  access_token_enc: Uint8Array
  agent_id: string
  followup_hours: number
  followup_instruction: string
  schedule: unknown
  source_intent: string
}

/** Whether this cycle runs the follow-ups (once every 5 minutes for the whole installation). */
async function claimTurn(db: Db): Promise<boolean> {
  const rows = await db.query(
    `insert into app_settings (key, value) values ('ai_followups_last', now()::text)
     on conflict (key) do update set value = excluded.value, updated_at = now()
       where app_settings.updated_at < now() - make_interval(secs => $1)
     returning key`,
    [EVERY_MS / 1000],
  )
  return rows.length > 0
}

/** Sends the follow-ups that are due. Returns how many went out. Never throws. */
export async function runFollowups(deps: FollowupDeps, opts: { force?: boolean } = {}): Promise<number> {
  const { db } = deps
  const now = (deps.now ?? (() => new Date()))()
  try {
    if (!opts.force && !(await claimTurn(db))) return 0
    const due = await db.query<Candidate>(
      `select c.id, c.igsid, acc.id account_id, acc.ig_user_id, acc.user_id, acc.platform, acc.access_token_enc,
              ag.id agent_id, ag.followup_hours, ag.followup_instruction, ag.schedule, c.source_intent
       from contacts c
       join ig_accounts acc on acc.id = c.ig_account_id and acc.status = 'ok'
       join ai_agents ag on ag.id = acc.ai_agent_id and ag.enabled and ag.followup_enabled
       where c.ai_mode = 'auto' and not c.blocked
         -- only with origin and reason recorded
         and c.source_channel is not null and btrim(coalesce(c.source_intent, '')) <> ''
         and c.last_inbound_at > $1::timestamptz - make_interval(hours => $2)
         and (c.ai_followup_at is null or c.ai_followup_at < c.last_inbound_at)
         and c.ai_followups < ag.followup_max
         and (c.whatsapp_sent_at is null or c.whatsapp_sent_at < c.last_inbound_at)
         and not exists (select 1 from flow_runs r where r.contact_id = c.id and r.status in ('running','waiting'))
         and coalesce((
           select m.direction = 'out' and m.ai and m.created_at < $1::timestamptz - make_interval(hours => ag.followup_hours)
           from messages m where m.contact_id = c.id and m.kind <> 'note' and m.error is null
           order by m.created_at desc limit 1
         ), false)
       order by c.last_inbound_at limit $3`,
      [now, FOLLOWUP_DEADLINE_H, BATCH],
    )
    let sent = 0
    for (const c of due) {
      if (await followUp(deps, c, now)) sent++
    }
    return sent
  } catch (e) {
    deps.log?.("ai followups failed", String(e))
    return 0
  }
}

async function followUp(deps: FollowupDeps, c: Candidate, now: Date): Promise<boolean> {
  const { db } = deps
  try {
    const schedule = cleanSchedule(c.schedule)
    if (schedule.mode !== "always" && !aiActiveNow(schedule, now, await userTimezone(db, c.user_id))) return false
    // claimed first, so two cycles at once never send it twice; a failure is not retried
    const claimed = await db.query(
      `update contacts set ai_followup_at = now(), ai_followups = ai_followups + 1
       where id = $1 and (ai_followup_at is null or ai_followup_at < last_inbound_at) returning id`,
      [c.id],
    )
    if (!claimed.length) return false
    const history = await loadHistory(db, c.id)
    const r = await runTurn(
      { db, ai: deps.ai, encKey: deps.encKey, now: deps.now },
      {
        userId: c.user_id,
        agentId: c.agent_id,
        contactId: c.id,
        source: "followup",
        history,
        text: FOLLOWUP_TEXT,
        situation: followupSituation(c.followup_hours, c.followup_instruction, c.source_intent),
      },
    )
    // nothing goes out when the AI would call the team or cannot run
    if (r.kind !== "reply" || !r.text.trim()) return false
    const s = await getAiSettings(db, c.user_id, c.agent_id)
    const account = { id: c.account_id, ig_user_id: c.ig_user_id, user_id: c.user_id }
    const buttons = r.whatsapp && validWhatsappNumber(s.whatsappNumber) ? [await whatsappButton(db, s, c.id, account, r.data ?? null, null)] : []
    const ig = c.platform === "whatsapp" && deps.wa ? deps.wa : c.platform === "facebook" && deps.fb ? deps.fb : c.platform === "instagram_fb" && deps.igfb ? deps.igfb : deps.ig
    const token = decrypt(c.access_token_enc, deps.encKey)
    await sendAi({ db, ig, ai: deps.ai, encKey: deps.encKey }, account, token, { id: c.id, igsid: c.igsid, ai_mode: "auto", ai_handoff_at: null, blocked: false }, r.text, buttons, c.agent_id)
    deps.log?.("ai follow-up", { contact: c.id })
    return true
  } catch (e) {
    deps.log?.("ai follow-up failed", { contact: c.id, error: String(e) })
    return false
  }
}
