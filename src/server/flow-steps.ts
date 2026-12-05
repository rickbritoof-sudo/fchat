// Where people stop in an automation. Counts come from flow_run_steps (one row per node a run
// entered) and flow_runs (where each run is now). Only runs that started after migration 0043
// have steps. Always inside one owner's automation.

import type { Db } from "./db"

export const DEFAULT_STUCK_HOURS = 24

export type StepStat = {
  nodeId: string
  /** people who entered this step */
  reached: number
  /** people waiting right now at this step, for less than the stuck time */
  waiting: number
  /** people waiting here for longer than the stuck time: they did not answer */
  stuck: number
  /** runs that ended at this step without finishing (failed, expired, cancelled) */
  dropped: number
}

export type FlowSteps = {
  stuckHours: number
  /** runs of this automation, all time */
  runs: number
  done: number
  steps: StepStat[]
}

export type StuckPerson = { contactId: string; name: string | null; username: string | null; nodeId: string; since: string; hours: number; status: string }

export const clampHours = (h: unknown) => {
  const n = Number(h)
  return Number.isFinite(n) && n >= 1 && n <= 720 ? Math.floor(n) : DEFAULT_STUCK_HOURS
}

async function owns(db: Db, userId: string, automationId: string) {
  const [a] = await db.query(`select 1 from automations a join ig_accounts acc on acc.id = a.ig_account_id where acc.user_id = $1 and a.id = $2`, [
    userId,
    automationId,
  ])
  return !!a
}

/** null when the automation is not this owner's. */
export async function flowSteps(db: Db, userId: string, automationId: string, stuckHours = DEFAULT_STUCK_HOURS): Promise<FlowSteps | null> {
  if (!(await owns(db, userId, automationId))) return null
  const hours = clampHours(stuckHours)
  const [reached, now, totals] = await Promise.all([
    db.query<{ node_id: string; n: number }>(`select node_id, count(distinct run_id)::int n from flow_run_steps where automation_id = $1 group by node_id`, [
      automationId,
    ]),
    db.query<{ current_node: string; status: string; n: number; stuck: number }>(
      `select r.current_node, r.status, count(*)::int n,
              count(*) filter (where r.status = 'waiting' and coalesce(s.at, r.updated_at) < now() - make_interval(hours => $2))::int stuck
       from flow_runs r
       left join lateral (select max(entered_at) at from flow_run_steps where run_id = r.id) s on true
       where r.automation_id = $1 and r.current_node is not null and r.status in ('waiting', 'failed', 'expired', 'cancelled')
       group by r.current_node, r.status`,
      [automationId, hours],
    ),
    db.query<{ runs: number; done: number }>(
      `select count(*)::int runs, count(*) filter (where status = 'done')::int done from flow_runs where automation_id = $1`,
      [automationId],
    ),
  ])
  const by = new Map<string, StepStat>()
  const get = (id: string) => {
    let s = by.get(id)
    if (!s) by.set(id, (s = { nodeId: id, reached: 0, waiting: 0, stuck: 0, dropped: 0 }))
    return s
  }
  for (const r of reached) get(r.node_id).reached = r.n
  for (const r of now) {
    const s = get(r.current_node)
    if (r.status === "waiting") {
      s.stuck += r.stuck
      s.waiting += r.n - r.stuck
    } else s.dropped += r.n
  }
  return { stuckHours: hours, runs: totals[0]?.runs ?? 0, done: totals[0]?.done ?? 0, steps: [...by.values()] }
}

/** Who is waiting at a step (or at any) for longer than the stuck time, oldest first. */
export async function stuckPeople(
  db: Db,
  userId: string,
  automationId: string,
  opts: { nodeId?: string; stuckHours?: number; limit?: number } = {},
): Promise<StuckPerson[] | null> {
  if (!(await owns(db, userId, automationId))) return null
  const hours = clampHours(opts.stuckHours)
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 50), 1), 200)
  const rows = await db.query<{ contact_id: string; name: string | null; username: string | null; current_node: string; since: Date | string; status: string }>(
    `select c.id contact_id, c.name, c.username, r.current_node, r.status, coalesce(s.at, r.updated_at) since
     from flow_runs r
     join contacts c on c.id = r.contact_id
     left join lateral (select max(entered_at) at from flow_run_steps where run_id = r.id) s on true
     where r.automation_id = $1 and r.status = 'waiting' and r.current_node is not null
       and ($3::text is null or r.current_node = $3)
       and coalesce(s.at, r.updated_at) < now() - make_interval(hours => $2)
     order by since asc limit $4`,
    [automationId, hours, opts.nodeId ?? null, limit],
  )
  return rows.map((r) => {
    const since = new Date(r.since)
    return {
      contactId: r.contact_id,
      name: r.name,
      username: r.username,
      nodeId: r.current_node,
      since: since.toISOString(),
      hours: Math.floor((Date.now() - since.getTime()) / 3_600_000),
      status: r.status,
    }
  })
}
