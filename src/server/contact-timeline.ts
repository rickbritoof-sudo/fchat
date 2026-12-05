// The "ficha" of one contact: what the sistema knows and what happened, newest first.
// Only facts that are recorded: comments, automation steps, funnel moves, handoffs.

import type { Db } from "./db"

export type DealKind = "created" | "moved" | "won" | "lost" | "reopened" | "note"

export type TimelineEvent =
  | { type: "first_contact"; at: Date; channel: string | null; keyword: string | null }
  | { type: "comment"; at: Date; text: string }
  | { type: "step"; at: Date; step: string; automation: string }
  | { type: "deal"; at: Date; kind: DealKind; from: string | null; to: string | null; by: string; note: string | null }
  | { type: "handoff"; at: Date; reason: string | null }
  | { type: "whatsapp"; at: Date }

export type ContactFicha = {
  messages: { total: number; inbound: number; last: Date | null }
  stage: { name: string; kind: string } | null
  origin: { channel: string | null; keyword: string | null; intent: string | null }
  events: TimelineEvent[]
}

const LIMIT = 60

export async function contactFicha(db: Db, contactId: string): Promise<ContactFicha> {
  const [c] = await db.query<{
    created_at: Date
    source_channel: string | null
    source_keyword: string | null
    source_intent: string | null
    ai_handoff_at: Date | null
    ai_handoff_reason: string | null
    whatsapp_sent_at: Date | null
  }>(
    `select created_at, source_channel, source_keyword, source_intent, ai_handoff_at, ai_handoff_reason, whatsapp_sent_at from contacts where id = $1`,
    [contactId],
  )
  if (!c) return { messages: { total: 0, inbound: 0, last: null }, stage: null, origin: { channel: null, keyword: null, intent: null }, events: [] }
  const [msgs, comments, steps, deals, stage] = await Promise.all([
    db.query<{ total: number; inbound: number; last: Date | null }>(
      `select count(*)::int total, count(*) filter (where direction = 'in')::int inbound, max(created_at) last from messages where contact_id = $1`,
      [contactId],
    ),
    db.query<{ text: string; at: Date }>(`select text, commented_at at from comment_events where contact_id = $1 order by commented_at desc limit $2`, [contactId, LIMIT]),
    db.query<{ step: string; at: Date; name: string }>(
      `select e.step, e.created_at at, a.name from automation_events e join automations a on a.id = e.automation_id
       where e.contact_id = $1 order by e.created_at desc limit $2`,
      [contactId, LIMIT],
    ),
    db.query<{ kind: DealKind; at: Date; from: string | null; to: string | null; by: string; note: string | null }>(
      `select da.kind, da.created_at at, fs.name "from", ts.name "to", da.by, da.note
       from crm_deal_activities da join crm_deals d on d.id = da.deal_id
       left join crm_stages fs on fs.id = da.from_stage_id left join crm_stages ts on ts.id = da.to_stage_id
       where d.contact_id = $1 order by da.created_at desc limit $2`,
      [contactId, LIMIT],
    ),
    db.query<{ name: string; kind: string }>(
      `select s.name, s.kind from crm_deals d join crm_stages s on s.id = d.stage_id where d.contact_id = $1 order by (d.status = 'open') desc, d.updated_at desc limit 1`,
      [contactId],
    ),
  ])
  const events: TimelineEvent[] = [
    { type: "first_contact", at: c.created_at, channel: c.source_channel, keyword: c.source_keyword },
    ...comments.map((x): TimelineEvent => ({ type: "comment", at: x.at, text: x.text.slice(0, 160) })),
    ...steps.map((x): TimelineEvent => ({ type: "step", at: x.at, step: x.step, automation: x.name })),
    ...deals.map((x): TimelineEvent => ({ type: "deal", at: x.at, kind: x.kind, from: x.from, to: x.to, by: x.by, note: x.note })),
  ]
  if (c.ai_handoff_at) events.push({ type: "handoff", at: c.ai_handoff_at, reason: c.ai_handoff_reason })
  if (c.whatsapp_sent_at) events.push({ type: "whatsapp", at: c.whatsapp_sent_at })
  events.sort((a, b) => b.at.getTime() - a.at.getTime())
  return {
    messages: msgs[0] ?? { total: 0, inbound: 0, last: null },
    stage: stage[0] ?? null,
    origin: { channel: c.source_channel, keyword: c.source_keyword, intent: c.source_intent },
    events: events.slice(0, LIMIT),
  }
}
