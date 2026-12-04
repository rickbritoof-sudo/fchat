// The agent answers any public comment no automation took (owner's choice per agent:
// ai_agents.answer_comments, off by default). Not a keyword trigger: it is how the agent
// behaves, like "answer every DM".
//
//   - waits a few minutes before answering, never right away;
//   - once per person per post (a person an automation already answered there is skipped);
//   - never our own comments (the engine drops them) and never the same comment twice;
//   - answers about what the person asked, only from the knowledge base; when it does not
//     know, or the subject is personal or about health, it invites the person to the DM.
//
// The queue lives in comment_events (ai_reply_status, ai_reply_due_at). It runs in every
// worker cycle (each webhook, the cron).

import type { Db } from "../db"
import { decrypt } from "../crypto"
import type { InstagramClient } from "../instagram"
import type { AiClient } from "./openrouter"
import { runTurn } from "./assistant"
import { classifyLesson } from "./guardrails"
import { userTimezone } from "./dm"
import { HANDOFF_MARKER } from "./rules"
import { aiActiveNow, cleanSchedule } from "./schedule"

/** The wait before answering, in minutes: a random moment in this range. */
export const COMMENT_DELAY_MIN = { min: 3, max: 8 }
/** A public answer stays short. */
export const COMMENT_MAX_CHARS = 300
const BATCH = 10
/** A failed answer (Instagram or the AI out for a moment) is tried again, up to this many times in all. */
export const COMMENT_MAX_ATTEMPTS = 3
/** Minutes before the next try: 5, then 15. */
const RETRY_MIN = [5, 15]
/** An answer left half-way (the server was stopped while sending) is taken up again after this. */
const STUCK_MS = 10 * 60_000

/** When the AI does not know the subject: the person is invited to the DM, where the team sees it. */
export const COMMENT_DM_INVITE = "Oi! Me chama no direct que a gente te ajuda por lá 😊"

export const commentSituation = (caption: string) => ({
  what: [
    "A pessoa escreveu um COMENTÁRIO PÚBLICO num post do Instagram (a mensagem dela é o comentário). Sua resposta aparece em público, embaixo do comentário.",
    caption ? `Legenda do post: «${caption.slice(0, 500)}»` : "",
    `Responda sobre o assunto do comentário em no máximo 2 frases curtas (até ${COMMENT_MAX_CHARS} caracteres), de forma calorosa, usando só o que está na base. Não peça nem cite dados pessoais, não fale de preço nem de saúde da pessoa em público e não escreva links.`,
    `Se o comentário só elogia ou reage, agradeça. Se a base não cobre o assunto, ou se for algo pessoal, de saúde ou de preço, responda só ${HANDOFF_MARKER} (o sistema convida a pessoa para o direct).`,
  ]
    .filter(Boolean)
    .join("\n"),
  instruction: "",
  link: "",
})

const randomDelayMs = () => (COMMENT_DELAY_MIN.min + Math.random() * (COMMENT_DELAY_MIN.max - COMMENT_DELAY_MIN.min)) * 60_000

/**
 * Called by the engine for a comment no automation took. Queues the AI answer when the
 * account's agent is on and answers comments. Returns whether it was queued.
 */
export async function queueCommentReply(db: Db, accountId: string, commentEventId: string, now = new Date()): Promise<boolean> {
  const [ok] = await db.query<{ id: string }>(
    `select ce.id from comment_events ce
     join ig_accounts acc on acc.id = ce.ig_account_id
     join ai_agents ag on ag.id = acc.ai_agent_id and ag.enabled and ag.answer_comments
     where ce.id = $1 and ce.ig_account_id = $2 and ce.ai_reply_status is null
       and btrim(ce.text) <> '' and ce.igsid <> acc.ig_user_id
       -- an automation already answered this person on this post
       and not exists (
         select 1 from comment_events o where o.ig_account_id = ce.ig_account_id and o.media_id = ce.media_id
           and o.igsid = ce.igsid and o.status in ('matched','replied'))
       and not exists (select 1 from contacts c where c.ig_account_id = ce.ig_account_id and c.igsid = ce.igsid and c.blocked)`,
    [commentEventId, accountId],
  )
  if (!ok) {
    // the agent answers comments but leaves this one: say why, so the owner can see it
    await db.query(
      `update comment_events ce set ai_reply_status = 'skipped', error = jsonb_build_object('reason', 'already answered by an automation on this post, blocked, or empty')
       from ig_accounts acc join ai_agents ag on ag.id = acc.ai_agent_id and ag.enabled and ag.answer_comments
       where ce.id = $1 and acc.id = $2 and ce.ig_account_id = acc.id and ce.ai_reply_status is null`,
      [commentEventId, accountId],
    )
    return false
  }
  try {
    const rows = await db.query(
      `update comment_events set ai_reply_status = 'pending', ai_reply_due_at = $2 where id = $1 and ai_reply_status is null returning id`,
      [commentEventId, new Date(now.getTime() + randomDelayMs())],
    )
    return rows.length > 0
  } catch (e) {
    // the unique index: this person already has an AI answer on this post
    if ((e as { code?: string })?.code === "23505") {
      await db.query(`update comment_events set ai_reply_status = 'skipped', error = '{"reason":"this person already has an AI answer on this post"}' where id = $1`, [
        commentEventId,
      ])
      return false
    }
    throw e
  }
}

export type CommentReplyDeps = {
  db: Db
  ig: InstagramClient
  fb?: InstagramClient
  igfb?: InstagramClient
  ai: AiClient
  encKey: string
  now?: () => Date
  log?: (msg: string, data?: unknown) => void
}

type Due = {
  id: string
  comment_id: string
  media_id: string
  text: string
  account_id: string
  user_id: string
  platform: "instagram" | "facebook" | "instagram_fb"
  access_token_enc: Uint8Array
  agent_id: string
  schedule: unknown
}

/** Answers the comments whose wait is over. Returns how many answers went out. Never throws. */
export async function runCommentReplies(deps: CommentReplyDeps): Promise<number> {
  const { db } = deps
  const now = (deps.now ?? (() => new Date()))()
  try {
    // a cycle stopped in the middle of an answer (serverless time limit): its comment is tried again
    await db.query(
      `update comment_events set
         ai_reply_status = case when coalesce((error->>'attempts')::int, 0) + 1 >= $3 then 'failed' else 'pending' end,
         ai_reply_due_at = $1,
         error = jsonb_build_object('attempts', coalesce((error->>'attempts')::int, 0) + 1, 'reason', 'interrupted while sending')
       where ai_reply_status = 'sending' and ai_reply_due_at < $2`,
      [now, new Date(now.getTime() - STUCK_MS), COMMENT_MAX_ATTEMPTS],
    )
    const due = await db.query<Due>(
      `select ce.id, ce.comment_id, ce.media_id, ce.text, acc.id account_id, acc.user_id, acc.platform, acc.access_token_enc,
              ag.id agent_id, ag.schedule
       from comment_events ce
       join ig_accounts acc on acc.id = ce.ig_account_id and acc.status = 'ok'
       join ai_agents ag on ag.id = acc.ai_agent_id
       where ce.ai_reply_status = 'pending' and ce.ai_reply_due_at <= $1
       order by ce.ai_reply_due_at limit $2`,
      [now, BATCH],
    )
    let sent = 0
    for (const c of due) if (await answer(deps, c, now)) sent++
    return sent
  } catch (e) {
    deps.log?.("ai comment replies failed", String(e))
    return 0
  }
}

async function answer(deps: CommentReplyDeps, c: Due, now: Date): Promise<boolean> {
  const { db } = deps
  // the agent may have been turned off, or stopped answering comments, while it waited
  const [ag] = await db.query<{ enabled: boolean; answer_comments: boolean }>(`select enabled, answer_comments from ai_agents where id = $1`, [c.agent_id])
  if (!ag?.enabled || !ag.answer_comments) {
    await db.query(`update comment_events set ai_reply_status = 'skipped', error = '{"reason":"the agent was turned off or stopped answering comments"}' where id = $1 and ai_reply_status = 'pending'`, [c.id])
    return false
  }
  // outside the agent's hours it waits for them (the comment stays pending)
  const schedule = cleanSchedule(c.schedule)
  if (schedule.mode !== "always" && !aiActiveNow(schedule, now, await userTimezone(db, c.user_id))) return false
  // claimed first, so two cycles never answer the same comment twice (due_at becomes the claim time)
  const claimed = await db.query(
    `update comment_events set ai_reply_status = 'sending', ai_reply_due_at = $2 where id = $1 and ai_reply_status = 'pending' returning id`,
    [c.id, now],
  )
  if (!claimed.length) return false
  try {
    const ig = c.platform === "facebook" && deps.fb ? deps.fb : c.platform === "instagram_fb" && deps.igfb ? deps.igfb : deps.ig
    const token = decrypt(c.access_token_enc, deps.encKey)
    // the post's caption tells what "the recipe" is; without it the AI uses only the comment
    const caption = (await ig.getMedia(token, c.media_id).catch(() => null))?.caption ?? ""
    const r = await runTurn(
      { db, ai: deps.ai, encKey: deps.encKey, now: deps.now },
      { userId: c.user_id, agentId: c.agent_id, source: "comment", history: [], text: c.text, situation: commentSituation(caption) },
    )
    if (r.kind === "unavailable") {
      // no key or no budget: nothing goes out, and it is not retried later
      await db.query(`update comment_events set ai_reply_status = 'failed', error = $2 where id = $1`, [c.id, JSON.stringify({ reason: `ai ${r.why}` })])
      return false
    }
    const text = publicText(r.kind === "reply" ? r.text : "")
    const status = text === COMMENT_DM_INVITE ? "team" : "sent"
    const res = await ig.replyToComment(token, c.comment_id, text)
    await db.query(`update comment_events set ai_reply_status = $2, ai_reply_text = $3, ai_reply_id = $4 where id = $1`, [c.id, status, text, res.id])
    deps.log?.("ai comment reply", { comment: c.comment_id, status })
    return true
  } catch (e) {
    // Instagram or the AI failed for a moment: tried again a bit later, a few times at most
    const [row] = await db.query<{ attempts: number }>(`select coalesce((error->>'attempts')::int, 0) + 1 attempts from comment_events where id = $1`, [c.id])
    const attempts = row?.attempts ?? 1
    const again = attempts < COMMENT_MAX_ATTEMPTS
    await db.query(`update comment_events set ai_reply_status = $2, ai_reply_due_at = $3, error = $4 where id = $1`, [
      c.id,
      again ? "pending" : "failed",
      again ? new Date(now.getTime() + RETRY_MIN[Math.min(attempts - 1, RETRY_MIN.length - 1)] * 60_000) : now,
      JSON.stringify({ attempts, reason: String(e).slice(0, 300) }),
    ])
    deps.log?.("ai comment reply failed", { comment: c.comment_id, attempts, retry: again, error: String(e) })
    return false
  }
}

/**
 * The text that goes out in public. Anything risky in public (a promise, a diagnosis, a
 * link, a phone, a price) or too long becomes the invitation to the DM.
 */
export function publicText(answer: string): string {
  const t = answer.trim()
  if (!t || t.length > COMMENT_MAX_CHARS) return COMMENT_DM_INVITE
  const v = classifyLesson(t)
  if (v.blocked || v.topic === "price") return COMMENT_DM_INVITE
  return t
}
