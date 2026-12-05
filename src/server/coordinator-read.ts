// Coordinator API, phase A: more reading, nothing changes (see API_COORDENADOR.md).
//
//   GET /accounts                 connected accounts and the agent each one answers with
//   GET /accounts/{id}            one account, with its funnel stages and counts
//   GET /agents/{id}/triggers     the agent's AI triggers and their limits
//   GET /automations              comment → DM automations of one account
//   GET /automations/{id}         one automation, as the dashboard wizard shows it
//   GET /posts                    the account's posts, from Meta
//   GET /contacts                 contacts of one account, with origin and funnel card
//   GET /contacts/{id}            one contact, with fields, tags, origin and card
//
// Everything is per connected account: lists that mix accounts never exist. When the
// installation has more than one account, accountId is required. Tokens never leave.

import type { Db } from "./db"
import { decrypt } from "./crypto"
import { feedClientFor } from "./channels"
import { IgError, type InstagramClient } from "./instagram"
import { loadWizard } from "./automations"
import { listTriggers, LINK_TITLE_MAX, MAX_INSTRUCTION, MAX_KEYWORDS, MAX_TRIGGERS, MENTION_COOLDOWN_MS } from "./ai/triggers"
import { ownAgent } from "./ai/agents"
import { isSourceChannel } from "./contact-origin"
import { loadMetrics } from "./post-insights"

export type ReadResponse = { status: number; body: unknown }
export type ReadDeps = { db: Db; encKey: string; igFor?: (platform: string) => InstagramClient }

const UUID = /^[0-9a-f-]{36}$/i
const fail = (status: number, code: string, message: string): ReadResponse => ({ status, body: { ok: false, error: { code, message } } })
const ok = (data: Record<string, unknown>): ReadResponse => ({ status: 200, body: { ok: true, ...data } })
const isFail = (x: unknown): x is ReadResponse => typeof x === "object" && x !== null && "status" in x && "body" in x

function intParam(v: string | null, def: number, min: number, max: number) {
  const n = Number(v)
  return v !== null && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def
}

const platformOf = (p: string) => (p === "facebook" ? "facebook" : p === "threads" ? "threads" : "instagram")

/**
 * The account a request is about. Given: it must be the owner's. Not given: allowed only
 * when there is exactly one account, so nothing is ever read across accounts by accident.
 */
export async function accountOr(db: Db, userId: string, raw: string | null): Promise<{ id: string; platform: string; ig_user_id: string; status: string } | ReadResponse> {
  if (raw) {
    if (!UUID.test(raw)) return fail(404, "not_found", "account not found")
    const [a] = await db.query<{ id: string; platform: string; ig_user_id: string; status: string; user_id: string }>(
      `select id, platform, ig_user_id, status, user_id from ig_accounts where id = $1`,
      [raw],
    )
    if (!a) return fail(404, "not_found", "account not found")
    if (a.user_id !== userId) return fail(403, "forbidden", "that account does not belong to this installation's owner")
    return a
  }
  const all = await db.query<{ id: string; platform: string; ig_user_id: string; status: string }>(
    `select id, platform, ig_user_id, status from ig_accounts where user_id = $1 and status <> 'disconnected' order by created_at`,
    [userId],
  )
  if (all.length === 1) return all[0]
  if (!all.length) return fail(404, "not_found", "no connected account")
  return fail(422, "account_required", `this installation has ${all.length} accounts: send accountId (see GET /accounts)`)
}

// ─── accounts ────────────────────────────────────────────────────────────

type AccountRow = {
  id: string
  platform: string
  username: string
  status: string
  token_expires_at: Date
  webhooks_subscribed: boolean
  agent_id: string | null
  agent_name: string | null
  contacts: number
  open_deals: number
  created_at: Date
}

const accountsSql = `
  select a.id, a.platform, a.username, a.status, a.token_expires_at, a.webhooks_subscribed, a.created_at,
         ag.id agent_id, ag.name agent_name,
         (select count(*)::int from contacts c where c.ig_account_id = a.id) contacts,
         (select count(*)::int from crm_deals d where d.ig_account_id = a.id and d.status = 'open') open_deals
  from ig_accounts a left join ai_agents ag on ag.id = a.ai_agent_id
  where a.user_id = $1`

const accountView = (a: AccountRow) => ({
  id: a.id,
  platform: platformOf(a.platform),
  loginType: a.platform,
  username: a.username,
  status: a.status,
  tokenExpiresAt: a.token_expires_at,
  webhooksSubscribed: a.webhooks_subscribed,
  agent: a.agent_id ? { id: a.agent_id, name: a.agent_name } : null,
  contacts: a.contacts,
  openDeals: a.open_deals,
  connectedAt: a.created_at,
})

export async function listAccountsRead(db: Db, userId: string): Promise<ReadResponse> {
  const rows = await db.query<AccountRow>(`${accountsSql} order by a.created_at, a.id`, [userId])
  return ok({ accounts: rows.map(accountView) })
}

export async function accountDetailRead(db: Db, userId: string, id: string): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, id)
  if (isFail(acc)) return acc
  const [row] = await db.query<AccountRow>(`${accountsSql} and a.id = $2`, [userId, acc.id])
  const stages = await db.query<{ id: string; name: string; kind: string; human_only: boolean; deals: number }>(
    `select s.id, s.name, s.kind, s.human_only, (select count(*)::int from crm_deals d where d.stage_id = s.id) deals
     from crm_stages s join crm_pipelines p on p.id = s.pipeline_id where p.ig_account_id = $1 order by s.position, s.created_at`,
    [acc.id],
  )
  const [{ n: automations }] = await db.query<{ n: number }>(`select count(*)::int n from automations where ig_account_id = $1`, [acc.id])
  return ok({
    account: accountView(row),
    automations,
    funnel: stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind, humanOnly: s.human_only, deals: s.deals })),
  })
}

// ─── AI triggers ─────────────────────────────────────────────────────────

export async function agentTriggersRead(db: Db, userId: string, rawAgent: string): Promise<ReadResponse> {
  const id = await ownAgent(db, userId, rawAgent)
  if (!id || id !== rawAgent) {
    if (UUID.test(rawAgent)) {
      const [other] = await db.query(`select 1 from ai_agents where id = $1`, [rawAgent])
      if (other) return fail(403, "forbidden", "that agent does not belong to this installation's owner")
    }
    return fail(404, "not_found", "agent not found")
  }
  const triggers = await listTriggers(db, userId, id)
  return ok({
    triggers,
    limits: {
      maxTriggers: MAX_TRIGGERS,
      maxKeywordsPerTrigger: MAX_KEYWORDS,
      maxInstruction: MAX_INSTRUCTION,
      maxLinkTitle: LINK_TITLE_MAX,
      storyMentionCooldownHours: MENTION_COOLDOWN_MS / 3600_000,
      kinds: ["keyword", "story_reply", "story_mention"],
    },
  })
}

// ─── automations ─────────────────────────────────────────────────────────

type AutomationRow = {
  id: string
  ig_account_id: string
  name: string
  status: string
  template: string | null
  created_at: Date
  updated_at: Date
  post_scope: string | null
  media_ids: string[] | null
  keywords_include: string[] | null
  keywords_exclude: string[] | null
  match: string | null
  public_replies: string[] | null
  runs: number
  runs_7d: number
}

const automationsSql = `
  select a.id, a.ig_account_id, a.name, a.status, a.template, a.created_at, a.updated_at,
         t.post_scope, t.media_ids, t.keywords_include, t.keywords_exclude, t.match, t.public_replies,
         (select count(*)::int from flow_runs r where r.automation_id = a.id) runs,
         (select count(*)::int from flow_runs r where r.automation_id = a.id and r.started_at > now() - interval '7 days') runs_7d
  from automations a
  join ig_accounts acc on acc.id = a.ig_account_id
  left join lateral (select * from triggers where automation_id = a.id order by created_at limit 1) t on true
  where acc.user_id = $1`

const automationView = (a: AutomationRow) => ({
  id: a.id,
  accountId: a.ig_account_id,
  name: a.name,
  status: a.status,
  template: a.template,
  trigger: a.post_scope
    ? {
        postScope: a.post_scope,
        postIds: a.media_ids ?? [],
        match: a.match,
        keywords: a.keywords_include ?? [],
        excludedKeywords: a.keywords_exclude ?? [],
        publicReplies: (a.public_replies ?? []).length,
      }
    : null,
  runs: { total: a.runs, last7d: a.runs_7d },
  createdAt: a.created_at,
  updatedAt: a.updated_at,
})

export async function listAutomationsRead(db: Db, userId: string, q: URLSearchParams): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, q.get("accountId"))
  if (isFail(acc)) return acc
  const status = q.get("status")
  if (status !== null && !["draft", "live", "stopped"].includes(status)) return fail(422, "validation", "status must be draft, live or stopped")
  const rows = await db.query<AutomationRow>(`${automationsSql} and a.ig_account_id = $2 and ($3::text is null or a.status = $3) order by a.created_at desc`, [
    userId,
    acc.id,
    status,
  ])
  return ok({ accountId: acc.id, automations: rows.map(automationView) })
}

export async function automationDetailRead(db: Db, userId: string, id: string): Promise<ReadResponse> {
  if (!UUID.test(id)) return fail(404, "not_found", "automation not found")
  const [row] = await db.query<AutomationRow>(`${automationsSql} and a.id = $2`, [userId, id])
  if (!row) {
    const [other] = await db.query(`select 1 from automations where id = $1`, [id])
    return other ? fail(403, "forbidden", "that automation does not belong to this installation's owner") : fail(404, "not_found", "automation not found")
  }
  const w = await loadWizard(db, userId, id)
  return ok({
    automation: automationView(row),
    // the same content the dashboard wizard edits
    content: w
      ? {
          scope: w.wizard.scope,
          posts: w.wizard.posts,
          match: w.wizard.match,
          keywords: w.wizard.include,
          excludedKeywords: w.wizard.exclude,
          publicReplies: w.wizard.publicReplies,
          firstDm: w.wizard.opening,
          askFollow: w.wizard.askFollow,
          askData: w.wizard.askData ?? { on: false, text: "", fields: ["name", "phone"] },
          linkDm: w.wizard.link,
        }
      : null,
  })
}

// ─── posts ───────────────────────────────────────────────────────────────

export async function listPostsRead(deps: ReadDeps, userId: string, q: URLSearchParams): Promise<ReadResponse> {
  const acc = await accountOr(deps.db, userId, q.get("accountId"))
  if (isFail(acc)) return acc
  if (acc.status !== "ok") return fail(409, "account_not_ok", `the account is ${acc.status}; reconnect it in the dashboard`)
  const [row] = await deps.db.query<{ access_token_enc: Uint8Array }>(`select access_token_enc from ig_accounts where id = $1`, [acc.id])
  const ig = deps.igFor ? deps.igFor(acc.platform) : feedClientFor(acc.platform)
  try {
    const token = decrypt(row.access_token_enc, deps.encKey)
    const r = await ig.listMedia(token, acc.ig_user_id, q.get("after") ?? undefined)
    const shown = r.data.filter((m) => m.media_product_type !== "STORY" && m.media_product_type !== "AD")
    // views, reach, likes, comments, shares, saves straight from Meta (null = Meta has no such number)
    const insights = await loadMetrics(ig, token, shown)
    return ok({
      accountId: acc.id,
      posts: shown.map((m) => ({
          id: m.id,
          url: m.permalink ?? null,
          caption: m.caption?.slice(0, 500) ?? "",
          kind: m.media_product_type === "REELS" ? "reel" : m.media_type === "CAROUSEL_ALBUM" ? "carousel" : "post",
          timestamp: m.timestamp,
          metrics: insights[m.id]?.metrics ?? null,
          metricsProblem: insights[m.id]?.problem ?? null,
        })),
      after: r.after ?? null,
    })
  } catch (e) {
    return fail(502, "meta_error", e instanceof IgError ? e.message : "Meta did not answer")
  }
}

// ─── contacts ────────────────────────────────────────────────────────────

type ContactRow = {
  id: string
  ig_account_id: string
  username: string | null
  name: string | null
  igsid: string
  phone_e164: string | null
  source_channel: string | null
  source_post_id: string | null
  source_keyword: string | null
  source_intent: string | null
  first_message_at: Date | null
  last_message_at: Date | null
  ai_mode: string
  ai_summary: string | null
  created_at: Date
  deal_id: string | null
  deal_stage_id: string | null
  deal_stage: string | null
  deal_status: string | null
  deal_value_cents: string | null
  tags: string[]
}

const contactsSql = `
  select c.id, c.ig_account_id, c.username, c.name, c.igsid, c.phone_e164,
         c.source_channel, c.source_post_id, c.source_keyword, c.source_intent, c.first_message_at,
         c.last_message_at, c.ai_mode, c.ai_summary, c.created_at,
         d.id deal_id, d.stage_id deal_stage_id, s.name deal_stage, d.status deal_status, d.value_cents::text deal_value_cents,
         coalesce((select array_agg(t.name order by ct.created_at) from contact_tags ct join tags t on t.id = ct.tag_id
                   where ct.contact_id = c.id), '{}') tags
  from contacts c
  join ig_accounts acc on acc.id = c.ig_account_id
  left join lateral (select * from crm_deals x where x.contact_id = c.id order by (x.status = 'open') desc, x.updated_at desc limit 1) d on true
  left join crm_stages s on s.id = d.stage_id
  where acc.user_id = $1`

const contactView = (c: ContactRow) => ({
  id: c.id,
  accountId: c.ig_account_id,
  username: c.username,
  name: c.name,
  phoneE164: c.phone_e164,
  origin: {
    channel: c.source_channel,
    postId: c.source_post_id,
    keyword: c.source_keyword,
    intent: c.source_intent,
    firstMessageAt: c.first_message_at,
  },
  deal: c.deal_id
    ? { id: c.deal_id, stageId: c.deal_stage_id, stage: c.deal_stage, status: c.deal_status, valueCents: c.deal_value_cents == null ? null : Number(c.deal_value_cents) }
    : null,
  aiMode: c.ai_mode,
  aiSummary: c.ai_summary,
  tags: c.tags,
  lastMessageAt: c.last_message_at,
  createdAt: c.created_at,
})

export async function listContactsRead(db: Db, userId: string, q: URLSearchParams): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, q.get("accountId"))
  if (isFail(acc)) return acc
  const source = q.get("source")
  if (source !== null && !isSourceChannel(source)) return fail(422, "validation", "invalid source")
  const stageId = q.get("stageId")
  if (stageId !== null && !UUID.test(stageId)) return fail(422, "validation", "invalid stageId")
  const search = (q.get("q") ?? "").trim().slice(0, 60)
  const limit = intParam(q.get("limit"), 50, 1, 200)
  const rows = await db.query<ContactRow>(
    `${contactsSql} and c.ig_account_id = $2
       and ($3::text is null or c.source_channel = $3)
       and ($4::uuid is null or d.stage_id = $4)
       and ($5 = '' or c.username ilike '%' || $5 || '%' or c.name ilike '%' || $5 || '%' or c.phone_e164 like '%' || $5 || '%')
     order by coalesce(c.last_message_at, c.created_at) desc limit $6`,
    [userId, acc.id, source, stageId, search, limit],
  )
  return ok({ accountId: acc.id, contacts: rows.map(contactView) })
}

export async function contactRead(db: Db, userId: string, id: string): Promise<ReadResponse> {
  if (!UUID.test(id)) return fail(404, "not_found", "contact not found")
  const [row] = await db.query<ContactRow>(`${contactsSql} and c.id = $2`, [userId, id])
  if (!row) {
    const [other] = await db.query(`select 1 from contacts where id = $1`, [id])
    return other ? fail(403, "forbidden", "that contact does not belong to this installation's owner") : fail(404, "not_found", "contact not found")
  }
  const fields = await db.query<{ key: string; value: string; by_ai: boolean }>(
    `select f.key, v.value, v.by_ai from contact_field_values v join custom_fields f on f.id = v.field_id where v.contact_id = $1`,
    [id],
  )
  return ok({ contact: { ...contactView(row), fields: Object.fromEntries(fields.map((f) => [f.key, f.value])) } })
}
