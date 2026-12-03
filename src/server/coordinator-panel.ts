// What the dashboard shows about the coordinator: is it connected, the lessons it
// proposed that wait for approval, its latest internal notes and the AI spend of the day.

import type { Db } from "./db"
import { COORDINATOR_TZ, MAX_PENDING_DRAFTS } from "./coordinator"
import { monthSpend } from "./ai/settings"
import { hasActiveKeys, listKeys, type CoordinatorKey } from "./coordinator-keys"
import { learningSummary, type LearningSummary } from "./ai/learning"

export type CoordinatorDraft = { id: string; kind: "example" | "rule"; question: string; answer: string; createdAt: Date; agent: string }
export type CoordinatorNote = { id: string; text: string; at: Date; contactId: string; contact: string | null }

export type CoordinatorOverview = {
  /** The API is open: a key was created in the dashboard or PLUGCHAT_COORDINATOR_SECRET is set. Values are never read here. */
  configured: boolean
  keys: CoordinatorKey[]
  drafts: CoordinatorDraft[]
  maxDrafts: number
  notes: CoordinatorNote[]
  spendTodayUsd: number
  spendMonthUsd: number
  monthlyBudgetUsd: number
  learning: LearningSummary
}

export async function coordinatorOverview(db: Db, userId: string, configured: boolean, notesLimit = 10): Promise<CoordinatorOverview> {
  const [drafts, notes, [today], month, [g], learning, keys, anyKey] = await Promise.all([
    db.query<{ id: string; kind: "example" | "rule"; question: string; answer: string; created_at: Date; agent: string | null }>(
      `select l.id, l.kind, l.question, l.answer, l.created_at, a.name agent
       from ai_lessons l left join ai_agents a on a.id = l.agent_id
       where l.user_id = $1 and l.source in ('coordinator','auto') and not l.enabled and l.undone_at is null and l.reason not like 'consolidated:%'
       order by l.created_at desc limit $2`,
      [userId, MAX_PENDING_DRAFTS],
    ),
    db.query<{ id: string; body: { text?: string }; at: Date; contact_id: string; username: string | null; name: string | null }>(
      `select m.id, m.body, m.created_at at, c.id contact_id, c.username, c.name
       from messages m join contacts c on c.id = m.contact_id join ig_accounts acc on acc.id = c.ig_account_id
       where acc.user_id = $1 and m.kind = 'note' and m.body->>'by' = 'coordinator'
       order by m.created_at desc limit $2`,
      [userId, notesLimit],
    ),
    db.query<{ usd: string | null }>(
      `select sum(cost_usd) usd from ai_usage
       where user_id = $1 and created_at >= ((now() at time zone $2)::date)::timestamp at time zone $2`,
      [userId, COORDINATOR_TZ],
    ),
    monthSpend(db, userId),
    db.query<{ monthly_budget_usd: string | number }>(`select monthly_budget_usd from ai_settings where user_id = $1`, [userId]),
    learningSummary(db, userId),
    listKeys(db, userId),
    hasActiveKeys(db),
  ])
  return {
    configured: configured || anyKey,
    keys,
    drafts: drafts.map((d) => ({ id: d.id, kind: d.kind, question: d.question, answer: d.answer, createdAt: d.created_at, agent: d.agent ?? "" })),
    maxDrafts: MAX_PENDING_DRAFTS,
    notes: notes.map((n) => ({ id: n.id, text: n.body?.text ?? "", at: n.at, contactId: n.contact_id, contact: n.name || (n.username ? `@${n.username}` : null) })),
    spendTodayUsd: Number(today?.usd ?? 0),
    spendMonthUsd: month,
    monthlyBudgetUsd: Number(g?.monthly_budget_usd ?? 10),
    learning,
  }
}
