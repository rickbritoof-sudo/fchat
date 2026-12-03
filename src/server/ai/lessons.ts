// The AI's "brain": what the team taught it. Each lesson is visible and editable in the
// dashboard and only enabled ones reach the model. Nothing is learned without a person:
// a lesson is created only when someone approves or corrects an answer, or writes a rule.

import type { Db } from "../db"
import { ownAgent } from "./agents"

export type Lesson = {
  id: string
  kind: "example" | "rule"
  question: string
  answer: string
  enabled: boolean
  source: "manual" | "inbox" | "simulator" | "coordinator"
  createdAt: Date
}

/** Max lessons sent to the model; the most recent ones win. */
export const MAX_LESSONS_IN_PROMPT = 60
export const MAX_LESSON_TEXT = 1500

type Row = { id: string; kind: Lesson["kind"]; question: string; answer: string; enabled: boolean; source: Lesson["source"]; created_at: Date }
const toLesson = (r: Row): Lesson => ({
  id: r.id,
  kind: r.kind,
  question: r.question,
  answer: r.answer,
  enabled: r.enabled,
  source: r.source,
  createdAt: r.created_at,
})

/** The lessons of one agent (the first one when none is given). */
export async function listLessons(
  db: Db,
  userId: string,
  opts: { enabledOnly?: boolean; limit?: number; agentId?: string | null } = {},
): Promise<Lesson[]> {
  const agentId = await ownAgent(db, userId, opts.agentId)
  if (!agentId) return []
  const rows = await db.query<Row>(
    `select id, kind, question, answer, enabled, source, created_at from ai_lessons
     where user_id = $1 and agent_id = $4 and ($2::boolean is not true or enabled)
     order by created_at desc limit $3`,
    [userId, opts.enabledOnly ?? false, opts.limit ?? 500, agentId],
  )
  return rows.map(toLesson)
}

export async function addLesson(
  db: Db,
  userId: string,
  l: { kind: Lesson["kind"]; question?: string; answer: string; source?: Lesson["source"]; enabled?: boolean },
  agentId?: string | null,
): Promise<Lesson> {
  const agent = await ownAgent(db, userId, agentId)
  if (!agent) throw new Error("agent not found")
  const [r] = await db.query<Row>(
    `insert into ai_lessons (user_id, agent_id, kind, question, answer, source, enabled) values ($1, $6, $2, $3, $4, $5, $7)
     returning id, kind, question, answer, enabled, source, created_at`,
    [userId, l.kind, (l.question ?? "").trim().slice(0, MAX_LESSON_TEXT), l.answer.trim().slice(0, MAX_LESSON_TEXT), l.source ?? "manual", agent, l.enabled ?? true],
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
       enabled = coalesce($5, enabled)
     where id = $1 and user_id = $2 returning id`,
    [id, userId, patch.question?.trim().slice(0, MAX_LESSON_TEXT) ?? null, patch.answer?.trim().slice(0, MAX_LESSON_TEXT) ?? null, patch.enabled ?? null],
  )
  return rows.length > 0
}

export async function deleteLesson(db: Db, userId: string, id: string): Promise<boolean> {
  return (await db.query(`delete from ai_lessons where id = $1 and user_id = $2 returning id`, [id, userId])).length > 0
}
