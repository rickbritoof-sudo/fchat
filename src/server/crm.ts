// CRM step 2: one sales funnel per connected account (migration 0020).
//
// The card (deal) belongs to a contact; a contact has at most one open card. The status
// (open, won, lost) is never written here: a database trigger takes it from the stage.
// Every change leaves a line in the card's timeline. Moves are checked against the
// card's updated_at, so two people moving the same card at once do not overwrite each other.

import type { Db } from "./db"

export type StageKind = "open" | "won" | "lost"
export type Stage = { id: string; name: string; position: number; kind: StageKind; human_only: boolean }
export type Pipeline = { id: string; account_id: string; name: string; stages: Stage[] }
export type Actor = { by: "human" | "ai" | "system"; userId?: string | null }

export const DEFAULT_STAGES: { name: string; kind: StageKind }[] = [
  { name: "Novo", kind: "open" },
  { name: "Em conversa", kind: "open" },
  { name: "Qualificado", kind: "open" },
  { name: "Ganho", kind: "won" },
  { name: "Perdido", kind: "lost" },
]

export const MAX_STAGES = 12
export const MAX_STAGE_NAME = 40
export const MAX_LOST_REASON = 200

const isUnique = (e: unknown) => (e as { code?: string })?.code === "23505"

/** The account's funnel, created with the default stages the first time. */
export async function ensurePipeline(db: Db, accountId: string): Promise<Pipeline> {
  let [p] = await db.query<{ id: string; name: string }>(`select id, name from crm_pipelines where ig_account_id = $1`, [accountId])
  if (!p) {
    ;[p] = await db.query<{ id: string; name: string }>(
      `insert into crm_pipelines (ig_account_id) values ($1)
       on conflict (ig_account_id) do update set name = crm_pipelines.name returning id, name`,
      [accountId],
    )
  }
  let stages = await listStages(db, p.id)
  if (!stages.length) {
    await db.tx(async (q) => {
      const again = await q.query(`select 1 from crm_stages where pipeline_id = $1 for update`, [p.id])
      if (again.length) return
      for (const [i, s] of DEFAULT_STAGES.entries()) {
        await q.query(`insert into crm_stages (pipeline_id, name, position, kind) values ($1, $2, $3, $4)`, [p.id, s.name, i + 1, s.kind])
      }
    })
    stages = await listStages(db, p.id)
  }
  return { id: p.id, account_id: accountId, name: p.name, stages }
}

async function listStages(db: Db, pipelineId: string): Promise<Stage[]> {
  return db.query<Stage>(
    `select id, name, position, kind, human_only from crm_stages where pipeline_id = $1 order by position, created_at`,
    [pipelineId],
  )
}

/**
 * The first card of a contact, in the first open stage. Only when the contact never had a
 * card: someone whose card was won or lost and who writes again is reopened by a person,
 * not by the robot.
 */
export async function ensureDeal(db: Db, contactId: string): Promise<string | null> {
  const [c] = await db.query<{ ig_account_id: string }>(`select ig_account_id from contacts where id = $1`, [contactId])
  if (!c) return null
  const [has] = await db.query<{ id: string }>(`select id from crm_deals where contact_id = $1 limit 1`, [contactId])
  if (has) return null
  const p = await ensurePipeline(db, c.ig_account_id)
  const first = p.stages.find((s) => s.kind === "open")
  if (!first) return null
  try {
    const [d] = await db.query<{ id: string }>(
      `insert into crm_deals (ig_account_id, pipeline_id, stage_id, contact_id)
       select $1, $2, $3, $4 where not exists (select 1 from crm_deals where contact_id = $4)
       returning id`,
      [c.ig_account_id, p.id, first.id, contactId],
    )
    if (!d) return null
    await activity(db, d.id, "created", { by: "system" }, null, first.id)
    return d.id
  } catch (e) {
    if (isUnique(e)) return null
    throw e
  }
}

async function activity(db: Db, dealId: string, kind: string, actor: Actor, from: string | null, to: string | null, note?: string | null) {
  await db.query(
    `insert into crm_deal_activities (deal_id, kind, from_stage_id, to_stage_id, by, user_id, note) values ($1, $2, $3, $4, $5, $6, $7)`,
    [dealId, kind, from, to, actor.by, actor.userId ?? null, note ?? null],
  )
}

export type MoveError = "not_found" | "stale" | "reason_required" | "human_only" | "open_elsewhere"

/**
 * Moves a card. expectedUpdatedAt is the card's updated_at as the mover saw it: if someone
 * changed the card since, nothing happens and "stale" comes back. A lost stage needs a
 * reason. The AI may not move a card into or out of a "human only" stage.
 */
export async function moveDeal(
  db: Db,
  o: { dealId: string; accountIds: string[]; stageId: string; expectedUpdatedAt?: string | null; lostReason?: string | null; actor: Actor },
): Promise<{ ok: true } | { ok: false; error: MoveError }> {
  const [d] = await db.query<{ id: string; pipeline_id: string; stage_id: string; contact_id: string; status: string; updated_at: Date }>(
    `select id, pipeline_id, stage_id, contact_id, status, updated_at from crm_deals where id = $1 and ig_account_id = any($2::uuid[])`,
    [o.dealId, o.accountIds],
  )
  if (!d) return { ok: false, error: "not_found" }
  const stages = await listStages(db, d.pipeline_id)
  const to = stages.find((s) => s.id === o.stageId)
  const from = stages.find((s) => s.id === d.stage_id)
  if (!to) return { ok: false, error: "not_found" }
  if (to.id === d.stage_id) return { ok: true }
  if (o.actor.by === "ai" && (to.human_only || from?.human_only)) return { ok: false, error: "human_only" }
  const reason = (o.lostReason ?? "").trim().slice(0, MAX_LOST_REASON)
  if (to.kind === "lost" && !reason) return { ok: false, error: "reason_required" }
  let updated: { id: string }[]
  try {
    updated = await db.query<{ id: string }>(
      `update crm_deals set stage_id = $2, lost_reason = $3
       where id = $1 and ($4::timestamptz is null or date_trunc('milliseconds', updated_at) = date_trunc('milliseconds', $4::timestamptz))
       returning id`,
      [d.id, to.id, to.kind === "lost" ? reason : null, o.expectedUpdatedAt ?? null],
    )
  } catch (e) {
    // reopening a card while the contact already has another open one
    if (isUnique(e)) return { ok: false, error: "open_elsewhere" }
    throw e
  }
  if (!updated.length) return { ok: false, error: "stale" }
  const kind = to.kind === "won" ? "won" : to.kind === "lost" ? "lost" : d.status !== "open" ? "reopened" : "moved"
  await activity(db, d.id, kind, o.actor, d.stage_id, to.id, to.kind === "lost" ? reason : null)
  return { ok: true }
}

export async function setDealValue(db: Db, accountIds: string[], dealId: string, valueCents: number | null, title: string | null) {
  const v = valueCents == null || !Number.isFinite(valueCents) || valueCents < 0 ? null : Math.round(valueCents)
  const r = await db.query(
    `update crm_deals set value_cents = $3, title = $4 where id = $1 and ig_account_id = any($2::uuid[]) returning id`,
    [dealId, accountIds, v, title?.trim().slice(0, 80) || null],
  )
  return r.length > 0
}

export async function addDealNote(db: Db, accountIds: string[], dealId: string, note: string, actor: Actor) {
  const text = note.trim().slice(0, 500)
  if (!text) return false
  const [d] = await db.query<{ id: string }>(`select id from crm_deals where id = $1 and ig_account_id = any($2::uuid[])`, [dealId, accountIds])
  if (!d) return false
  await activity(db, d.id, "note", actor, null, null, text)
  return true
}

/** A person opens a card by hand for a contact that has none open (e.g. a returning client). */
export async function openDeal(db: Db, accountIds: string[], contactId: string, actor: Actor): Promise<string | null> {
  const [c] = await db.query<{ ig_account_id: string }>(
    `select ig_account_id from contacts where id = $1 and ig_account_id = any($2::uuid[])`,
    [contactId, accountIds],
  )
  if (!c) return null
  const p = await ensurePipeline(db, c.ig_account_id)
  const first = p.stages.find((s) => s.kind === "open")
  if (!first) return null
  try {
    const [d] = await db.query<{ id: string }>(
      `insert into crm_deals (ig_account_id, pipeline_id, stage_id, contact_id) values ($1, $2, $3, $4) returning id`,
      [c.ig_account_id, p.id, first.id, contactId],
    )
    await activity(db, d.id, "created", actor, null, first.id)
    return d.id
  } catch (e) {
    if (isUnique(e)) return null
    throw e
  }
}

// ─── stages ──────────────────────────────────────────────────────────────

export type StageError = "bad_name" | "too_many" | "not_empty" | "last_open" | "not_found"

async function ownedPipeline(db: Db, accountIds: string[], pipelineId: string) {
  const [p] = await db.query<{ id: string }>(`select id from crm_pipelines where id = $1 and ig_account_id = any($2::uuid[])`, [
    pipelineId,
    accountIds,
  ])
  return p ?? null
}

const cleanName = (n: string) => n.replace(/\s+/g, " ").trim().slice(0, MAX_STAGE_NAME)

export async function addStage(db: Db, accountIds: string[], pipelineId: string, name: string, kind: StageKind = "open"): Promise<StageError | null> {
  const n = cleanName(name)
  if (!n) return "bad_name"
  if (!(await ownedPipeline(db, accountIds, pipelineId))) return "not_found"
  const stages = await listStages(db, pipelineId)
  if (stages.length >= MAX_STAGES) return "too_many"
  // a new open stage goes before the won/lost ones
  const closedAt = stages.findIndex((s) => s.kind !== "open")
  const pos = kind === "open" && closedAt >= 0 ? stages[closedAt].position : (stages.at(-1)?.position ?? 0) + 1
  await db.query(`update crm_stages set position = position + 1 where pipeline_id = $1 and position >= $2`, [pipelineId, pos])
  await db.query(`insert into crm_stages (pipeline_id, name, position, kind) values ($1, $2, $3, $4)`, [pipelineId, n, pos, kind])
  return null
}

async function ownedStage(db: Db, accountIds: string[], stageId: string) {
  const [s] = await db.query<Stage & { pipeline_id: string }>(
    `select s.id, s.name, s.position, s.kind, s.human_only, s.pipeline_id from crm_stages s
     join crm_pipelines p on p.id = s.pipeline_id where s.id = $1 and p.ig_account_id = any($2::uuid[])`,
    [stageId, accountIds],
  )
  return s ?? null
}

export async function updateStage(
  db: Db,
  accountIds: string[],
  stageId: string,
  patch: { name?: string; humanOnly?: boolean },
): Promise<StageError | null> {
  const s = await ownedStage(db, accountIds, stageId)
  if (!s) return "not_found"
  const name = patch.name === undefined ? s.name : cleanName(patch.name)
  if (!name) return "bad_name"
  await db.query(`update crm_stages set name = $2, human_only = $3 where id = $1`, [s.id, name, patch.humanOnly ?? s.human_only])
  return null
}

/** Swaps a stage with its neighbour. */
export async function moveStage(db: Db, accountIds: string[], stageId: string, dir: -1 | 1): Promise<StageError | null> {
  const s = await ownedStage(db, accountIds, stageId)
  if (!s) return "not_found"
  const stages = await listStages(db, s.pipeline_id)
  const i = stages.findIndex((x) => x.id === s.id)
  const other = stages[i + dir]
  if (!other) return null
  await db.tx(async (q) => {
    await q.query(`update crm_stages set position = $2 where id = $1`, [s.id, other.position])
    await q.query(`update crm_stages set position = $2 where id = $1`, [other.id, s.position])
  })
  return null
}

export async function deleteStage(db: Db, accountIds: string[], stageId: string): Promise<StageError | null> {
  const s = await ownedStage(db, accountIds, stageId)
  if (!s) return "not_found"
  const [used] = await db.query(`select 1 from crm_deals where stage_id = $1 limit 1`, [s.id])
  if (used) return "not_empty"
  if (s.kind === "open") {
    const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from crm_stages where pipeline_id = $1 and kind = 'open'`, [s.pipeline_id])
    if (n <= 1) return "last_open"
  }
  await db.query(`delete from crm_stages where id = $1`, [s.id])
  return null
}

// ─── board ───────────────────────────────────────────────────────────────

export type BoardDeal = {
  id: string
  stage_id: string
  status: StageKind
  title: string | null
  value_cents: string | null
  lost_reason: string | null
  updated_at: Date
  contact_id: string
  username: string | null
  name: string | null
  profile_pic_url: string | null
  platform: string
  igsid: string
  source_channel: string | null
  source_keyword: string | null
  source_intent: string | null
  ai_mode: string | null
}

/** Cards of one funnel, newest activity first, at most `limit` per stage. */
export async function boardDeals(db: Db, pipelineId: string, limit = 100): Promise<BoardDeal[]> {
  return db.query<BoardDeal>(
    `select * from (
       select d.id, d.stage_id, d.status, d.title, d.value_cents::text value_cents, d.lost_reason, d.updated_at,
              c.id contact_id, c.username, c.name, c.profile_pic_url, case when a.platform = 'instagram_fb' then 'instagram' else a.platform end platform, c.igsid, c.source_channel, c.source_keyword, c.source_intent, c.ai_mode,
              row_number() over (partition by d.stage_id order by d.updated_at desc) n
       from crm_deals d join contacts c on c.id = d.contact_id join ig_accounts a on a.id = c.ig_account_id
       where d.pipeline_id = $1
     ) x where n <= $2 order by updated_at desc`,
    [pipelineId, limit],
  )
}

/** The contact's current card (open first, else the latest), for the inbox side panel. */
export async function contactDeal(db: Db, contactId: string) {
  const [d] = await db.query<{ id: string; stage_id: string; status: StageKind; value_cents: string | null; updated_at: Date; pipeline_id: string }>(
    `select id, stage_id, status, value_cents::text value_cents, updated_at, pipeline_id from crm_deals
     where contact_id = $1 order by (status = 'open') desc, updated_at desc limit 1`,
    [contactId],
  )
  if (!d) return null
  return { ...d, stages: await listStages(db, d.pipeline_id) }
}
