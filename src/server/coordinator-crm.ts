// Coordinator API, phase E: the CRM, read per account (see API_COORDENADOR.md).
//
//   GET /crm/pipeline?accountId=             the account's funnel: stages with how many cards and value
//   GET /contacts/{id}/timeline              everything about one person: messages, comments, card moves
//   GET /activity?accountId=&since=&limit=   what happened in one account: new contacts, card moves,
//                                            comments answered
//
// Read only. Every answer is about one account: with more than one account, accountId is
// required, so a coordinator never mixes two businesses in one analysis.

import type { Db } from "./db"
import { conversationTimeline, messageText } from "./inbox"
import { ensurePipeline } from "./crm"
import { accountOr, type ReadResponse } from "./coordinator-read"

const UUID = /^[0-9a-f-]{36}$/i
const fail = (status: number, code: string, message: string): ReadResponse => ({ status, body: { ok: false, error: { code, message } } })
const ok = (data: Record<string, unknown>): ReadResponse => ({ status: 200, body: { ok: true, ...data } })
const isFail = (x: unknown): x is ReadResponse => typeof x === "object" && x !== null && "status" in x && "body" in x

export async function pipelineRead(db: Db, userId: string, q: URLSearchParams): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, q.get("accountId"))
  if (isFail(acc)) return acc
  const p = await ensurePipeline(db, acc.id)
  const counts = await db.query<{ stage_id: string; n: number; value: string | null }>(
    `select stage_id, count(*)::int n, sum(value_cents)::text value from crm_deals where pipeline_id = $1 group by stage_id`,
    [p.id],
  )
  const by = new Map(counts.map((c) => [c.stage_id, c]))
  const stages = p.stages.map((s) => ({
    id: s.id,
    name: s.name,
    position: s.position,
    kind: s.kind,
    humanOnly: s.human_only,
    cards: by.get(s.id)?.n ?? 0,
    valueCents: Number(by.get(s.id)?.value ?? 0),
  }))
  const total = (k: string) => stages.filter((s) => s.kind === k).reduce((n, s) => n + s.cards, 0)
  return ok({ accountId: acc.id, pipeline: { id: p.id, name: p.name, stages }, totals: { open: total("open"), won: total("won"), lost: total("lost") } })
}

type DealActivity = { id: string; at: Date; kind: string; by: string; note: string | null; from_stage: string | null; to_stage: string | null }

export async function contactTimelineRead(db: Db, userId: string, id: string, q: URLSearchParams): Promise<ReadResponse> {
  if (!UUID.test(id)) return fail(404, "not_found", "contact not found")
  const [c] = await db.query<{ id: string; account_id: string; user_id: string }>(
    `select c.id, acc.id account_id, acc.user_id from contacts c join ig_accounts acc on acc.id = c.ig_account_id where c.id = $1`,
    [id],
  )
  if (!c) return fail(404, "not_found", "contact not found")
  if (c.user_id !== userId) return fail(403, "forbidden", "that contact does not belong to this installation's owner")
  const limitRaw = Number(q.get("limit"))
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(500, Math.round(limitRaw)) : 200
  const [items, deals] = await Promise.all([
    conversationTimeline(userId, id, limit, db),
    db.query<DealActivity>(
      `select a.id, a.created_at at, a.kind, a.by, a.note, fs.name from_stage, ts.name to_stage
       from crm_deal_activities a
       join crm_deals d on d.id = a.deal_id
       left join crm_stages fs on fs.id = a.from_stage_id
       left join crm_stages ts on ts.id = a.to_stage_id
       where d.contact_id = $1 order by a.created_at desc limit 100`,
      [id],
    ),
  ])
  const timeline = [
    ...items.map((t) =>
      t.type === "message"
        ? {
            type: "message" as const,
            id: t.id,
            at: t.at,
            direction: t.direction,
            kind: t.kind,
            text: messageText(t.kind, (t.body ?? {}) as Record<string, unknown>),
            by: t.direction === "in" ? "contact" : t.ai ? "ai" : t.sent_by === "human" ? "team" : "automation",
            automation: t.automation,
            error: t.error?.message ?? null,
          }
        : { type: "comment" as const, id: t.id, at: t.at, text: t.text, status: t.status, automation: t.automation },
    ),
    ...deals.map((d) => ({ type: "card" as const, id: d.id, at: d.at, kind: d.kind, by: d.by, fromStage: d.from_stage, toStage: d.to_stage, note: d.note })),
  ].sort((x, y) => new Date(x.at).getTime() - new Date(y.at).getTime())
  return ok({ contactId: id, accountId: c.account_id, timeline })
}

export async function activityRead(db: Db, userId: string, q: URLSearchParams, now = new Date()): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, q.get("accountId"))
  if (isFail(acc)) return acc
  const sinceRaw = q.get("since")
  const since = sinceRaw ? new Date(sinceRaw) : new Date(now.getTime() - 24 * 3600_000)
  if (Number.isNaN(since.getTime())) return fail(422, "validation", "since must be an ISO date")
  const limitRaw = Number(q.get("limit"))
  const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(500, Math.round(limitRaw)) : 100
  const [contacts, cards, comments, queue] = await Promise.all([
    db.query<{ id: string; at: Date; username: string | null; source_channel: string | null; source_keyword: string | null; source_post_id: string | null }>(
      `select id, created_at at, username, source_channel, source_keyword, source_post_id from contacts
       where ig_account_id = $1 and created_at >= $2 order by created_at desc limit $3`,
      [acc.id, since, limit],
    ),
    db.query<DealActivity & { contact_id: string; username: string | null }>(
      `select a.id, a.created_at at, a.kind, a.by, a.note, fs.name from_stage, ts.name to_stage, d.contact_id, c.username
       from crm_deal_activities a
       join crm_deals d on d.id = a.deal_id and d.ig_account_id = $1
       join contacts c on c.id = d.contact_id
       left join crm_stages fs on fs.id = a.from_stage_id
       left join crm_stages ts on ts.id = a.to_stage_id
       where a.created_at >= $2 and a.kind <> 'created' order by a.created_at desc limit $3`,
      [acc.id, since, limit],
    ),
    db.query<{ status: string; ai_reply_status: string | null; n: number }>(
      `select status, ai_reply_status, count(*)::int n from comment_events where ig_account_id = $1 and created_at >= $2 group by 1, 2`,
      [acc.id, since],
    ),
    // the comments the agent was asked to answer, to see where each one is
    db.query<{ id: string; at: Date; username: string | null; text: string; ai_reply_status: string; ai_reply_due_at: Date | null; ai_reply_text: string | null; error: { attempts?: number; reason?: string } | null }>(
      `select id, created_at at, username, text, ai_reply_status, ai_reply_due_at, ai_reply_text, error from comment_events
       where ig_account_id = $1 and created_at >= $2 and ai_reply_status is not null order by created_at desc limit 20`,
      [acc.id, since],
    ),
  ])
  const sum = (f: (r: (typeof comments)[number]) => boolean) => comments.filter(f).reduce((n, r) => n + r.n, 0)
  const events = [
    ...contacts.map((c) => ({
      type: "contact.created",
      at: c.at,
      contactId: c.id,
      username: c.username,
      origin: { channel: c.source_channel, keyword: c.source_keyword, postId: c.source_post_id },
    })),
    ...cards.map((d) => ({ type: `card.${d.kind}`, at: d.at, contactId: d.contact_id, username: d.username, by: d.by, fromStage: d.from_stage, toStage: d.to_stage, note: d.note })),
  ]
    .sort((x, y) => new Date(y.at).getTime() - new Date(x.at).getTime())
    .slice(0, limit)
  return ok({
    accountId: acc.id,
    since,
    comments: {
      total: sum(() => true),
      byAutomation: sum((r) => r.status === "replied" || r.status === "matched"),
      byAi: sum((r) => r.ai_reply_status === "sent"),
      sentToDm: sum((r) => r.ai_reply_status === "team"),
      unanswered: sum((r) => r.status === "ignored" && (r.ai_reply_status === null || r.ai_reply_status === "skipped" || r.ai_reply_status === "failed")),
      aiWaiting: sum((r) => r.ai_reply_status === "pending" || r.ai_reply_status === "sending"),
      aiFailed: sum((r) => r.ai_reply_status === "failed"),
    },
    aiCommentQueue: queue.map((c) => ({
      commentEventId: c.id,
      at: c.at,
      username: c.username,
      text: c.text.slice(0, 200),
      status: c.ai_reply_status,
      // pending: when it will be answered; sending: when the answer started
      dueAt: c.ai_reply_due_at,
      reply: c.ai_reply_text,
      attempts: c.error?.attempts ?? 0,
      reason: c.error?.reason ? c.error.reason.replace(/access_token=[^&\s]+/gi, "access_token=***").slice(0, 300) : null,
    })),
    events,
  })
}
