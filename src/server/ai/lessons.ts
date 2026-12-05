// The AI's "brain": what it was taught. Each lesson is visible and editable in the
// dashboard and only enabled ones reach the model. Lessons come from the team (approving or
// correcting an answer, writing a rule), from the coordinator (always a draft) and, when the
// owner allows it for an agent, from the AI itself (see learning.ts: guardrails first).

import type { Db } from "../db"
import { ownAgent } from "./agents"
import { classifyLesson } from "./guardrails"

export type Lesson = {
  id: string
  kind: "example" | "rule"
  question: string
  answer: string
  enabled: boolean
  source: "manual" | "inbox" | "simulator" | "coordinator" | "auto"
  createdAt: Date
  /** low = tone and manner only; high = touches price, hours, procedures, health, promises or links. */
  risk: "low" | "high"
  /** Went live with no person looking at it: the dashboard shows an Undo button. */
  autoActivated: boolean
  /** Why it is a draft, was discarded or was switched off by the consolidation ("draft:", "blocked:", "consolidated:"). */
  reason: string
  undoneAt: Date | null
  /** The skill this lesson belongs to (null = a loose lesson of the agent). */
  skillId: string | null
}

/** Max lessons sent to the model; the most recent ones win. */
export const MAX_LESSONS_IN_PROMPT = 60
export const MAX_LESSON_TEXT = 1500

type Row = {
  id: string
  kind: Lesson["kind"]
  question: string
  answer: string
  enabled: boolean
  source: Lesson["source"]
  created_at: Date
  risk: Lesson["risk"]
  auto_activated: boolean
  reason: string
  undone_at: Date | null
  skill_id: string | null
}
const COLS = "id, kind, question, answer, enabled, source, created_at, risk, auto_activated, reason, undone_at, skill_id"
const toLesson = (r: Row): Lesson => ({
  id: r.id,
  kind: r.kind,
  question: r.question,
  answer: r.answer,
  enabled: r.enabled,
  source: r.source,
  createdAt: r.created_at,
  risk: r.risk,
  autoActivated: r.auto_activated,
  reason: r.reason,
  undoneAt: r.undone_at,
  skillId: r.skill_id,
})

/** The lessons of one agent (the first one when none is given). */
export async function listLessons(
  db: Db,
  userId: string,
  opts: { enabledOnly?: boolean; limit?: number; agentId?: string | null; includeBlocked?: boolean } = {},
): Promise<Lesson[]> {
  const agentId = await ownAgent(db, userId, opts.agentId)
  if (!agentId) return []
  const rows = await db.query<Row>(
    `select ${COLS} from ai_lessons
     where user_id = $1 and agent_id = $4 and ($2::boolean is not true or enabled)
       and ($5::boolean or not (undone_at is not null and reason like 'blocked:%'))
     order by created_at desc limit $3`,
    [userId, opts.enabledOnly ?? false, opts.limit ?? 500, agentId, opts.includeBlocked ?? false],
  )
  return rows.map(toLesson)
}

export async function addLesson(
  db: Db,
  userId: string,
  l: {
    kind: Lesson["kind"]
    question?: string
    answer: string
    source?: Lesson["source"]
    enabled?: boolean
    autoActivated?: boolean
    reason?: string
    /** Stored already undone (discarded by the guardrails). */
    undone?: boolean
  },
  agentId?: string | null,
): Promise<Lesson> {
  const agent = await ownAgent(db, userId, agentId)
  if (!agent) throw new Error("agent not found")
  const question = (l.question ?? "").trim().slice(0, MAX_LESSON_TEXT)
  const answer = l.answer.trim().slice(0, MAX_LESSON_TEXT)
  // informational for people-made lessons (the badge in the dashboard); decisive for the AI's own
  const risk = classifyLesson(`${question} ${answer}`).risk
  const [r] = await db.query<Row>(
    `insert into ai_lessons (user_id, agent_id, kind, question, answer, source, enabled, risk, auto_activated, reason, undone_at)
     values ($1, $6, $2, $3, $4, $5, $7, $8, $9, $10, case when $11::boolean then now() end)
     returning ${COLS}`,
    [userId, l.kind, question, answer, l.source ?? "manual", agent, l.enabled ?? true, risk, l.autoActivated ?? false, l.reason ?? "", l.undone ?? false],
  )
  return toLesson(r)
}

/** Edits only the user's own lessons; returns false if the lesson is not theirs. */
export async function updateLesson(
  db: Db,
  userId: string,
  id: string,
  patch: { question?: string; answer?: string; enabled?: boolean },
): Promise<boolean> {
  const rows = await db.query(
    `update ai_lessons set
       question = coalesce($3, question),
       answer = coalesce($4, answer),
       enabled = coalesce($5, enabled),
       -- turning it on again is a person's decision: it is no longer "undone" or consolidated away
       undone_at = case when $5 is true then null else undone_at end,
       reason = case when $5 is true then '' else reason end
     where id = $1 and user_id = $2 returning id`,
    [id, userId, patch.question?.trim().slice(0, MAX_LESSON_TEXT) ?? null, patch.answer?.trim().slice(0, MAX_LESSON_TEXT) ?? null, patch.enabled ?? null],
  )
  return rows.length > 0
}

export async function deleteLesson(db: Db, userId: string, id: string): Promise<boolean> {
  return (await db.query(`delete from ai_lessons where id = $1 and user_id = $2 returning id`, [id, userId])).length > 0
}

/** Undo of a lesson that went live by itself: off, remembered as undone so it is never learned again. */
export async function undoLesson(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db.query(
    `update ai_lessons set enabled = false, undone_at = now(), reason = 'undone:owner'
     where id = $1 and user_id = $2 and auto_activated and enabled returning id`,
    [id, userId],
  )
  return rows.length > 0
}
