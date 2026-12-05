// Coordinator API v1 (read-only + simulate). An outside assistant (the owner's personal
// agent) asks about the installation without a browser. It never answers DMs: it reads
// and tests. Everything is for the installation's owner (one installation = one user).
// The handler is a pure function of the request so it is tested without HTTP.

import { ownerReport } from "./owner-report"
import { createAdApi, createAdSetApi, createCampaignApi } from "./meta-ads-write"
import { requestChangeApi } from "./meta-ads-manage"
import { httpAds, type AdsClient } from "./meta-ads"
import { env } from "./env"
import { adAccountsRead, adActionsRead, adLinkApi, adCampaignsRead, adPolicyRead, adReportRead } from "./coordinator-ads"
import { webhookDiagnostics } from "./webhook-diagnostics"
import type { InstagramClient } from "./instagram"
import {
  accountOr,
  accountDetailRead,
  agentTriggersRead,
  automationDetailRead,
  contactRead,
  listAccountsRead,
  listAutomationsRead,
  listContactsRead,
  listPostsRead,
} from "./coordinator-read"
import { safeEqual } from "./crypto"
import { findKey, hasActiveKeys, type KeyScope } from "./coordinator-keys"
import { createAgentApi, deleteAgentApi, linkAccountApi, unlinkAccountApi, updateAgentApi, type Actor } from "./coordinator-agents"
import { createSkillApi, deleteSkillApi, disableSkillApi, skillsRead, updateSkillApi } from "./coordinator-skills"
import { createTriggerApi, deleteTriggerApi, updateTriggerApi } from "./coordinator-triggers"
import { replyCommentApi, sendDmApi } from "./coordinator-send"
import { publisherFor as realPublisher, type InstagramPublisher } from "./instagram-publish"
import { publishNow } from "./posts-publish"
import type { FacebookPublisher } from "./facebook-publish"
import { accountPostRead, accountPostsRead, approvePostApi, cancelScheduleApi, createPostApi, schedulePostApi, deletePostApi, switchesPatchApi, switchesRead, threadsRepliesRead, threadsTriggersRead, threadsTriggerWrite, threadsAutoReplyApi } from "./coordinator-posts"
import { activityRead, contactTimelineRead, pipelineRead } from "./coordinator-crm"
import { flowActivateApi, flowReadApi, flowSaveApi, flowStepsReadApi, flowStuckReadApi } from "./coordinator-flow"
import { changeTagsApi, moveCardApi } from "./coordinator-crm-write"
import { inboxStateApi } from "./coordinator-inbox"
import { cardValueApi, stageApi } from "./coordinator-funnel"
import { periodReportRead } from "./coordinator-reports"
import { deleteAutomationApi, duplicateAutomationApi, knowledgeDraftApi } from "./coordinator-extras"
import { catalogFieldApi, catalogRead, catalogSegmentApi, catalogTagApi, contactFieldApi } from "./coordinator-catalog"
import { activateAutomationApi, createAutomationApi, pauseAutomationApi, testAutomationApi, updateAutomationApi } from "./coordinator-automations"
import type { Db } from "./db"
import { conversationTimeline, getConversationContact, inboxCounts, listConversations, messageText, type InboxFilters } from "./inbox"
import { listAgents, ownAgent } from "./ai/agents"
import { learningSummary } from "./ai/learning"
import { addLesson, deleteLesson, listLessons, MAX_LESSON_TEXT, MAX_LESSONS_IN_PROMPT, updateLesson } from "./ai/lessons"
import { runTurn } from "./ai/assistant"
import type { AiClient } from "./ai/openrouter"
import type { HistoryItem } from "./ai/prompt"
import { classifyLesson, decideLearned } from "./ai/guardrails"
import { getAiSettings, monthSpend } from "./ai/settings"
import { listTriggers, MENTION_TEXT, pickTrigger, situation, type InboundKind } from "./ai/triggers"

export const COORDINATOR_TZ = "America/Sao_Paulo"
export const RATE_LIMIT_PER_MIN = 60

export type CoordinatorRequest = {
  method: string
  /** Path after /api/coordinator/v1, already split: ["agents", "<id>", "lessons"]. */
  path: string[]
  query: URLSearchParams
  body: unknown
  authorization: string | null
}

export type CoordinatorResponse = { status: number; body: unknown; headers?: Record<string, string> }

export type CoordinatorDeps = {
  db: Db
  /** PLUGCHAT_COORDINATOR_SECRET (optional, old way). With no secret and no key created, the API is closed (503). */
  secret: string | undefined
  ai: AiClient
  encKey: string
  version: string
  limiter?: RateLimiter
  now?: () => Date
  /** Meta client per platform, for GET /posts (tests pass a fake). */
  igFor?: (platform: string) => InstagramClient
  /** Instagram publisher per platform, for POST .../publish (tests pass a fake). */
  publisherFor?: (platform: string) => InstagramPublisher
  /** Facebook Page publisher for POST .../publish (tests pass a fake). */
  facebookPublisher?: FacebookPublisher
  /** Threads publisher for POST .../publish (tests pass a fake). */
  threadsPublisher?: InstagramPublisher
  /** Shorter waits for Meta processing in tests. */
  publishWait?: { waitMs: number; pollMs: number; sleep: (ms: number) => Promise<void> }
  /** Meta Ads client, read only (tests pass a fake). */
  ads?: AdsClient
}

/** Best-effort per server instance: serverless instances do not share memory. */
export class RateLimiter {
  private start = 0
  private count = 0
  constructor(private max = RATE_LIMIT_PER_MIN) {}
  /** Seconds to wait when over the limit; 0 = go ahead. */
  hit(nowMs: number): number {
    if (nowMs - this.start >= 60_000) {
      this.start = nowMs
      this.count = 0
    }
    this.count++
    return this.count > this.max ? Math.ceil((this.start + 60_000 - nowMs) / 1000) : 0
  }
}

const fail = (status: number, code: string, message: string, headers?: Record<string, string>): CoordinatorResponse => ({
  status,
  body: { ok: false, error: { code, message } },
  headers,
})
const ok = (data: Record<string, unknown>): CoordinatorResponse => ({ status: 200, body: { ok: true, ...data } })

const UUID = /^[0-9a-f-]{36}$/i

/** The owner of the installation: the only user. */
async function ownerId(db: Db): Promise<string | null> {
  const [u] = await db.query<{ id: string }>(`select id from users order by created_at limit 1`)
  return u?.id ?? null
}

/** The agent's id, or the error response (404 not there, 403 it belongs to someone else). */
async function agentOr(db: Db, userId: string, raw: string | null | undefined): Promise<{ id: string } | CoordinatorResponse> {
  const id = await ownAgent(db, userId, raw ?? undefined)
  if (id) return { id }
  if (raw && UUID.test(raw)) {
    const [other] = await db.query(`select 1 from ai_agents where id = $1`, [raw])
    if (other) return fail(403, "forbidden", "that agent does not belong to this installation's owner")
  }
  return fail(404, "not_found", "agent not found")
}

const isFail = (x: unknown): x is CoordinatorResponse => typeof x === "object" && x !== null && "status" in x && "body" in x

function intParam(v: string | null, def: number, min: number, max: number) {
  const n = Number(v)
  return v !== null && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def
}

export async function handleCoordinator(deps: CoordinatorDeps, req: CoordinatorRequest): Promise<CoordinatorResponse> {
  const endpoint = `${req.method} /${req.path.join("/")}`
  const res = await dispatch(deps, req).catch((e) => {
    console.error("[coordinator] internal error", endpoint, String(e))
    return fail(500, "internal", "unexpected error")
  })
  // no secret, no header and no message bodies in the log
  console.log("[coordinator]", endpoint, res.status)
  return res
}

async function dispatch(deps: CoordinatorDeps, req: CoordinatorRequest): Promise<CoordinatorResponse> {
  const { db } = deps
  // Two ways in: a key created in the dashboard (read or write) or the old
  // PLUGCHAT_COORDINATOR_SECRET variable (always full access).
  let scope: KeyScope | null = null
  let key: { id: string | null; name: string } = { id: null, name: "env" }
  if (deps.secret && req.authorization && safeEqual(req.authorization, `Bearer ${deps.secret}`)) scope = "write"
  else if (req.authorization?.startsWith("Bearer ")) {
    const k = await findKey(db, req.authorization.slice(7).trim())
    if (k) {
      scope = k.scope
      key = { id: k.id, name: k.name }
    }
  }
  if (!scope) {
    if (!deps.secret && !(await hasActiveKeys(db))) return fail(503, "coordinator_not_configured", "no API key was created and PLUGCHAT_COORDINATOR_SECRET is not set")
    return fail(401, "unauthorized", "missing, wrong or revoked key")
  }
  // a read key only reads: GET and the simulator (it changes nothing)
  // dry runs only read: /simulate and /automations/{id}/test
  const dryRun =
    req.method === "POST" &&
    ((req.path[0] === "simulate" && req.path.length === 1) || (req.path[0] === "automations" && req.path[2] === "test" && req.path.length === 3))
  if (scope === "read" && req.method !== "GET" && !dryRun) {
    return fail(403, "read_only_key", "this key can only read; create a read and write key to change things")
  }
  const wait = (deps.limiter ?? defaultLimiter).hit((deps.now?.() ?? new Date()).getTime())
  if (wait > 0) return fail(429, "rate_limited", "too many requests", { "Retry-After": String(wait) })

  const userId = await ownerId(db)
  if (!userId) return fail(503, "unavailable", "the installation has no owner yet")

  const [a, b, c] = req.path
  const get = req.method === "GET"
  const post = req.method === "POST"
  const actor: Actor = { userId, keyId: key.id, keyName: key.name }

  if (get && a === "health" && !b) return health(deps, userId)
  if (get && a === "agents" && !b) return ok({ agents: await listAgents(db, userId) })
  if (get && a === "agents" && b && !c) return agentDetail(db, userId, b)
  if (get && a === "agents" && b && c === "lessons" && req.path.length === 3) return lessons(db, userId, b, req.query)
  if (get && a === "agents" && b && c === "triggers" && req.path.length === 3) return agentTriggersRead(db, userId, b)
  if (get && a === "agents" && b && c === "skills" && req.path.length === 3) return skillsRead(db, userId, b)
  if (get && a === "agents" && b && c === "skills" && req.path.length === 4) return skillsRead(db, userId, b, req.path[3])
  // phase A (read only, per account): see coordinator-read.ts
  if (get && a === "accounts" && !b) return listAccountsRead(db, userId)
  // posts panel, phase 1 (per account): see coordinator-posts.ts
  if (get && a === "accounts" && b && c === "posts" && req.path.length === 3) return accountPostsRead(db, userId, b, req.query)
  if (get && a === "accounts" && b && c === "posts" && req.path.length === 4) return accountPostRead(db, userId, b, req.path[3])
  if (get && a === "accounts" && b && c === "threads" && req.path[3] === "replies" && req.path.length === 4) return threadsRepliesRead(db, userId, b, req.query)
  if (a === "accounts" && b && c === "threads" && req.path[3] === "auto-reply") {
    if (get && req.path.length === 4) return threadsAutoReplyApi(db, actor, b, "read", undefined)
    if (post && req.path.length === 5 && req.path[4] === "approve") return threadsAutoReplyApi(db, actor, b, "approve", req.body)
    if (post && req.path.length === 5 && req.path[4] === "disable") return threadsAutoReplyApi(db, actor, b, "disable", req.body)
  }
  if (a === "accounts" && b && c === "threads" && req.path[3] === "triggers") {
    const tid = req.path[4]
    const act = req.path[5]
    if (get && req.path.length === 4) return threadsTriggersRead(db, userId, b)
    if (get && req.path.length === 5) return threadsTriggersRead(db, userId, b, tid)
    if (post && req.path.length === 4) return threadsTriggerWrite(db, actor, b, "create", undefined, req.body)
    if (req.method === "PATCH" && req.path.length === 5) return threadsTriggerWrite(db, actor, b, "update", tid, req.body)
    if (post && req.path.length === 6 && act === "approve") return threadsTriggerWrite(db, actor, b, "approve", tid, req.body)
    if (post && req.path.length === 6 && act === "disable") return threadsTriggerWrite(db, actor, b, "disable", tid, req.body)
    if (req.method === "DELETE" && req.path.length === 5) return threadsTriggerWrite(db, actor, b, "delete", tid, req.body)
  }
  if (get && a === "accounts" && b && c === "switches" && req.path.length === 3) return switchesRead(db, userId, b)
  if (req.method === "PATCH" && a === "accounts" && b && c === "switches" && req.path.length === 3) return switchesPatchApi(db, actor, b, req.body)
  if (post && a === "accounts" && b && c === "posts" && req.path.length === 3) return createPostApi(db, actor, b, req.body, deps.now?.())
  if (post && a === "accounts" && b && c === "posts" && req.path[4] === "approve" && req.path.length === 5) return approvePostApi(db, actor, b, req.path[3], req.body)
  if (post && a === "accounts" && b && c === "posts" && req.path[4] === "publish" && req.path.length === 5) {
    // the account must be the owner's; publishNow checks approval and the switches before any call to Meta
    const acc = await accountOr(db, userId, b)
    if ("body" in acc) return acc as CoordinatorResponse
    return publishNow({ db, encKey: deps.encKey, publisherFor: deps.publisherFor ?? realPublisher, facebookPublisher: deps.facebookPublisher, threadsPublisher: deps.threadsPublisher, now: deps.now, ...deps.publishWait }, actor, acc.id, req.path[3]) as Promise<CoordinatorResponse>
  }
  if (post && a === "accounts" && b && c === "posts" && req.path[4] === "schedule" && req.path.length === 5) return schedulePostApi(db, actor, b, req.path[3], req.body, deps.now?.())
  if (post && a === "accounts" && b && c === "posts" && req.path[4] === "cancel-schedule" && req.path.length === 5) return cancelScheduleApi(db, actor, b, req.path[3])
  if (req.method === "DELETE" && a === "accounts" && b && c === "posts" && req.path.length === 4) return deletePostApi(db, actor, b, req.path[3])
  if (get && a === "accounts" && b && !c) return accountDetailRead(db, userId, b)
  if (get && a === "automations" && !b) return listAutomationsRead(db, userId, req.query)
  if (get && a === "automations" && b && !c) return automationDetailRead(db, userId, b)
  if (get && a === "posts" && !b) return listPostsRead({ db, encKey: deps.encKey, igFor: deps.igFor }, userId, req.query)
  if (get && a === "contacts" && !b) return listContactsRead(db, userId, req.query)
  if (get && a === "contacts" && b && !c) return contactRead(db, userId, b)
  // phase E (the CRM, read per account): see coordinator-crm.ts
  if (get && a === "crm" && b === "pipeline" && !c) return pipelineRead(db, userId, req.query)
  if (get && a === "contacts" && b && c === "timeline" && req.path.length === 3) return contactTimelineRead(db, userId, b, req.query)
  if (get && a === "activity" && !b) return activityRead(db, userId, req.query, deps.now?.())
  if (get && a === "inbox" && !b) return inbox(db, userId, req.query)
  if (get && a === "inbox" && b && !c) return contactDetail(db, userId, b)
  if (get && a === "report" && b === "daily" && !c) return dailyReport(db, userId, req.query)
  if (get && a === "report" && (b === "weekly" || b === "monthly") && !c) return periodReportRead(db, userId, b, req.query)
  // Meta Ads, read only: see coordinator-ads.ts
  if (get && a === "ads" && b === "accounts" && !c) return adAccountsRead(db, userId, req.query) as Promise<CoordinatorResponse>
  if (get && a === "ads" && b === "campaigns" && !c) return adCampaignsRead({ db, encKey: deps.encKey, ads: deps.ads }, userId, req.query) as Promise<CoordinatorResponse>
  if (get && a === "ads" && b === "report" && !c) return adReportRead({ db, encKey: deps.encKey, ads: deps.ads }, userId, req.query) as Promise<CoordinatorResponse>
  if (get && a === "ads" && b === "policy" && !c) return adPolicyRead(db, userId, req.query) as Promise<CoordinatorResponse>
  if (get && a === "ads" && b === "actions" && !c) return adActionsRead(db, userId, req.query) as Promise<CoordinatorResponse>
  if (post && a === "ads" && b === "accounts" && c && req.path[3] === "link" && req.path.length === 4) return adLinkApi(db, actor, c, req.body) as Promise<CoordinatorResponse>
  // Meta Ads, creation: always PAUSED, under the owner's rules (see meta-ads-write.ts)
  if (post && a === "ads" && ["campaigns", "adsets", "ads"].includes(b ?? "") && !c) {
    const adsDeps = { db, encKey: deps.encKey, ads: deps.ads ?? httpAds(env.apiVersion()) }
    const create = b === "campaigns" ? createCampaignApi : b === "adsets" ? createAdSetApi : createAdApi
    return create(adsDeps, actor, req.body) as Promise<CoordinatorResponse>
  }
  // Meta Ads, turn on/off and budgets: under the owner's rules, spending waits for approval (see meta-ads-manage.ts)
  const op = req.path[3]
  if (post && a === "ads" && ["campaigns", "adsets", "ads"].includes(b ?? "") && c && (op === "status" || op === "budget") && req.path.length === 4) {
    const adsDeps = { db, encKey: deps.encKey, ads: deps.ads ?? httpAds(env.apiVersion()) }
    const type = b === "campaigns" ? "campaign" : b === "adsets" ? "adset" : "ad"
    return requestChangeApi(adsDeps, actor, type, c, op, req.body) as Promise<CoordinatorResponse>
  }
  if (get && a === "diagnostics" && b === "webhook" && !c) {
    const data = await webhookDiagnostics(db, userId, { live: req.query.get("live") === "1", encKey: deps.encKey })
    return ok(data)
  }
  // phase B (agents and account links, with the owner's approval where it matters): see coordinator-agents.ts
  if (post && a === "agents" && !b) return createAgentApi(db, actor, req.body)
  if (req.method === "PATCH" && a === "agents" && b && !c) return updateAgentApi(db, actor, b, req.body)
  if (req.method === "DELETE" && a === "agents" && b && !c) return deleteAgentApi(db, actor, b, req.body)
  if (post && a === "agents" && b && (c === "link" || c === "unlink") && req.path.length === 3) {
    return c === "link" ? linkAccountApi(db, actor, b, req.body) : unlinkAccountApi(db, actor, b, req.body)
  }
  // phase C2 (AI triggers; turning one on needs the owner's yes): see coordinator-triggers.ts
  const d = req.path[3]
  if (post && a === "agents" && b && c === "triggers" && req.path.length === 3) return createTriggerApi(db, actor, b, req.body)
  if (req.method === "PATCH" && a === "agents" && b && c === "triggers" && d && req.path.length === 4) return updateTriggerApi(db, actor, b, d, req.body)
  if (req.method === "DELETE" && a === "agents" && b && c === "triggers" && d && req.path.length === 4) return deleteTriggerApi(db, actor, b, d)
  // phase 4 of skills (born turned off; what goes live needs the owner's yes): see coordinator-skills.ts
  if (a === "agents" && b && c === "skills") {
    if (post && req.path.length === 3) return createSkillApi(db, actor, b, req.body)
    if (req.method === "PATCH" && d && req.path.length === 4) return updateSkillApi(db, actor, b, d, req.body)
    if (post && d && req.path[4] === "disable" && req.path.length === 5) return disableSkillApi(db, actor, b, d)
    if (req.method === "DELETE" && d && req.path.length === 4) return deleteSkillApi(db, actor, b, d, req.body)
  }
  // phase C3 (automations: born drafts; activating needs the owner's yes; test sends nothing): see coordinator-automations.ts
  if (post && a === "automations" && !b) return createAutomationApi(db, actor, req.body)
  if (req.method === "PATCH" && a === "automations" && b && !c) return updateAutomationApi(db, actor, b, req.body)
  if (get && a === "automations" && b && c === "flow" && req.path.length === 3) return flowReadApi(db, userId, b)
  if (get && a === "automations" && b && c === "steps" && req.path.length === 3) return flowStepsReadApi(db, userId, b, req.query)
  if (get && a === "automations" && b && c === "steps" && req.path[3] === "stuck" && req.path.length === 4) return flowStuckReadApi(db, userId, b, req.query)
  if (post && a === "automations" && b && c === "flow" && req.path.length === 3) return flowSaveApi(db, actor, b, req.body)
  if (post && a === "automations" && b && c === "flow" && req.path[3] === "activate" && req.path.length === 4) return flowActivateApi(db, actor, b, req.body)
  if (post && a === "automations" && b && c === "activate" && req.path.length === 3) return activateAutomationApi(db, actor, b, req.body)
  if (post && a === "automations" && b && c === "pause" && req.path.length === 3) return pauseAutomationApi(db, actor, b)
  if (post && a === "automations" && b && c === "test" && req.path.length === 3) return testAutomationApi(db, userId, b, req.body)
  // phase D (sending: owner's yes, Meta's 24 h window, one message until the person answers): see coordinator-send.ts
  const sendDeps = { db, encKey: deps.encKey, igFor: deps.igFor, now: deps.now }
  if (post && a === "contacts" && b && c === "send" && req.path.length === 3) return sendDmApi(sendDeps, actor, b, req.body)
  if (post && a === "comments" && b && c === "reply" && req.path.length === 3) return replyCommentApi(sendDeps, actor, b, req.body)
  // phase E writing (approved by the owner): move a card, change tags, always with confirmedByOwner
  if (post && a === "contacts" && b && c === "card" && req.path.length === 3) return moveCardApi(db, actor, b, req.body)
  if (post && a === "contacts" && b && c === "tags" && req.path.length === 3) return changeTagsApi(db, actor, b, req.body)
  if (post && a === "simulate" && !b) return simulate(deps, userId, req.body)
  if (post && a === "lessons" && !b) return proposeLesson(db, userId, req.body)
  if (post && a === "lessons" && b && (c === "approve" || c === "reject") && req.path.length === 3) {
    return c === "approve" ? approveLesson(db, userId, b, req.body) : rejectLesson(db, userId, b)
  }
  if (post && a === "lessons" && b && (c === "disable" || c === "delete") && req.path.length === 3) {
    return c === "disable" ? disableLesson(db, userId, b) : removeLesson(db, userId, b)
  }
  if (post && a === "inbox" && b && c === "note" && req.path.length === 3) return addNote(db, userId, b, req.body)
  if (a === "crm" && b === "stages" && !c && (req.method === "POST" || req.method === "PATCH" || req.method === "DELETE")) return stageApi(db, actor, req.method, req.body)
  if (post && a === "contacts" && b && c === "value" && req.path.length === 3) return cardValueApi(db, actor, b, req.body)
  if (post && a === "automations" && b && c === "duplicate" && req.path.length === 3) return duplicateAutomationApi(db, actor, b, req.body)
  if (req.method === "DELETE" && a === "automations" && b && !c) return deleteAutomationApi(db, actor, b, req.body)
  if (post && a === "agents" && b && c === "knowledge" && req.path[3] === "draft" && req.path.length === 4) return knowledgeDraftApi({ db, ai: deps.ai, encKey: deps.encKey }, actor, b, req.body)
  if (get && a === "catalog" && !b) return catalogRead(db, userId)
  if (post && a === "contacts" && b && c === "field" && req.path.length === 3) return contactFieldApi(db, actor, b, req.body)
  if (a === "catalog" && b && !c && (req.method === "POST" || req.method === "PATCH" || req.method === "DELETE")) {
    const m = req.method
    if (b === "tags") return catalogTagApi(db, actor, m, req.body)
    if (b === "fields") return catalogFieldApi(db, actor, m, req.body)
    if (b === "segments" && m !== "PATCH") return catalogSegmentApi(db, actor, m, req.body)
  }
  if (post && a === "inbox" && b && c === "state" && req.path.length === 3) return inboxStateApi(db, actor, b, req.body)

  const known = ["health", "agents", "inbox", "report", "simulate", "lessons", "diagnostics", "accounts", "automations", "posts", "contacts", "comments", "crm", "activity", "catalog"]
  if (known.includes(a ?? "") && !get && !post) return fail(405, "method_not_allowed", "method not allowed")
  return fail(404, "not_found", "no such endpoint")
}

const defaultLimiter = new RateLimiter()

async function health(deps: CoordinatorDeps, userId: string): Promise<CoordinatorResponse> {
  const { db } = deps
  const [agents, s, spend, [acc]] = await Promise.all([
    listAgents(db, userId),
    getAiSettings(db, userId),
    monthSpend(db, userId, deps.now?.()),
    db.query<{ n: number }>(`select count(*)::int n from ig_accounts where user_id = $1 and status <> 'disconnected'`, [userId]),
  ])
  return ok({
    version: deps.version,
    agents: agents.length,
    accountsConnected: acc?.n ?? 0,
    aiEnabled: agents.some((x) => x.enabled),
    hasKey: s.hasKey,
    keyFromEnv: s.keyFromEnv,
    model: s.model,
    monthSpendUsd: spend,
    monthlyBudgetUsd: s.monthlyBudgetUsd,
  })
}

async function agentDetail(db: Db, userId: string, raw: string): Promise<CoordinatorResponse> {
  const ag = await agentOr(db, userId, raw)
  if (isFail(ag)) return ag
  const [row] = await db.query<{ name: string }>(`select name from ai_agents where id = $1`, [ag.id])
  const s = await getAiSettings(db, userId, ag.id)
  // getAiSettings never carries the OpenRouter key, only hasKey
  return ok({ id: ag.id, name: row?.name ?? "", ...s })
}

async function lessons(db: Db, userId: string, raw: string, q: URLSearchParams): Promise<CoordinatorResponse> {
  const ag = await agentOr(db, userId, raw)
  if (isFail(ag)) return ag
  const en = q.get("enabled")
  if (en !== null && en !== "true" && en !== "false") return fail(422, "validation", "enabled must be true or false")
  const limit = intParam(q.get("limit"), MAX_LESSONS_IN_PROMPT, 1, 500)
  // filter before limiting: ask for everything the database allows, then cut
  const all = await listLessons(db, userId, { agentId: ag.id, enabledOnly: en === "true" })
  const list = (en === "false" ? all.filter((l) => !l.enabled) : all).slice(0, limit)
  return ok({ lessons: list })
}

async function inbox(db: Db, userId: string, q: URLSearchParams): Promise<CoordinatorResponse> {
  const folder = q.get("folder") ?? "all"
  const status = q.get("status") ?? "open"
  const sort = q.get("sort") ?? "new"
  const unread = q.get("unread")
  if (!["all", "reminders", "starred", "handoff"].includes(folder)) return fail(422, "validation", "invalid folder")
  if (!["open", "closed"].includes(status)) return fail(422, "validation", "invalid status")
  if (!["new", "old"].includes(sort)) return fail(422, "validation", "invalid sort")
  if (unread !== null && unread !== "true" && unread !== "false") return fail(422, "validation", "unread must be true or false")
  const f: InboxFilters = {
    folder: folder as InboxFilters["folder"],
    status: status as InboxFilters["status"],
    sort: sort as InboxFilters["sort"],
    unread: unread === "true",
    q: (q.get("q") ?? "").trim().slice(0, 60),
  }
  const [counts, rows] = await Promise.all([inboxCounts(userId, db), listConversations(userId, f, intParam(q.get("limit"), 50, 1, 100), db)])
  return ok({ counts, conversations: rows })
}

async function contactDetail(db: Db, userId: string, id: string): Promise<CoordinatorResponse> {
  if (!UUID.test(id)) return fail(404, "not_found", "contact not found")
  const contact = await getConversationContact(userId, id, db)
  if (!contact) {
    const [other] = await db.query(`select 1 from contacts where id = $1`, [id])
    return other ? fail(403, "forbidden", "that contact does not belong to this installation's owner") : fail(404, "not_found", "contact not found")
  }
  const [timeline, fields, tags, [extra]] = await Promise.all([
    conversationTimeline(userId, id, 200, db),
    db.query<{ key: string; value: string }>(
      `select f.key, v.value from contact_field_values v join custom_fields f on f.id = v.field_id where v.contact_id = $1`,
      [id],
    ),
    db.query<{ name: string; by_ai: boolean }>(
      `select t.name, ct.by_ai from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = $1 order by ct.created_at`,
      [id],
    ),
    db.query<{ ai_summary: string | null }>(`select ai_summary from contacts where id = $1`, [id]),
  ])
  return ok({
    contact: { ...contact, ai_summary: extra?.ai_summary ?? null },
    timeline: timeline.map((t) => (t.type === "message" ? { ...t, text: messageText(t.kind, (t.body ?? {}) as Record<string, unknown>) } : t)),
    fields: Object.fromEntries(fields.map((x) => [x.key, x.value])),
    tags: tags.map((x) => ({ name: x.name, byAi: x.by_ai })),
  })
}

async function dailyReport(db: Db, userId: string, q: URLSearchParams): Promise<CoordinatorResponse> {
  const date = q.get("date")
  if (date !== null && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail(422, "validation", "date must be YYYY-MM-DD")
  // the day, in the clinic's time zone: [from, to)
  const [day] = await db.query<{ d: string; from: Date; to: Date }>(
    `select d::text d, (d::timestamp at time zone $2) "from", ((d + 1)::timestamp at time zone $2) "to"
     from (select coalesce($1::date, (now() at time zone $2)::date) d) x`,
    [date, COORDINATOR_TZ],
  ).catch(() => [undefined])
  if (!day) return fail(422, "validation", "invalid date")
  const accountId = q.get("accountId")
  if (accountId !== null && !/^[0-9a-f-]{36}$/i.test(accountId)) return fail(422, "validation", "accountId must be an account id (see GET /accounts)")
  const owner = await ownerReport(db, userId, { from: day.from, to: day.to }, accountId ?? undefined)
  if (accountId && !owner.accounts.length) return fail(404, "not_found", "account not found")
  const [counts, [conv], handoffs, usage, s, spendMonth, recent, learning] = await Promise.all([
    inboxCounts(userId, db),
    db.query<{ n: number }>(
      `select count(*)::int n from contacts c join ig_accounts acc on acc.id = c.ig_account_id
       where acc.user_id = $1 and c.last_message_at >= $2 and c.last_message_at < $3`,
      [userId, day.from, day.to],
    ),
    db.query<{ contactId: string; username: string | null; reason: string | null; at: Date }>(
      `select c.id "contactId", c.username, c.ai_handoff_reason reason, c.ai_handoff_at "at"
       from contacts c join ig_accounts acc on acc.id = c.ig_account_id
       where acc.user_id = $1 and c.ai_handoff_at >= $2 and c.ai_handoff_at < $3 order by c.ai_handoff_at`,
      [userId, day.from, day.to],
    ),
    db.query<{ source: string; usd: string | null }>(
      `select source, sum(cost_usd) usd from ai_usage where user_id = $1 and created_at >= $2 and created_at < $3 group by source`,
      [userId, day.from, day.to],
    ),
    getAiSettings(db, userId),
    monthSpend(db, userId),
    listLessons(db, userId, { enabledOnly: true, limit: 5 }),
    learningSummary(db, userId),
  ])
  const bySource = Object.fromEntries(usage.map((u) => [u.source, Number(u.usd ?? 0)]))
  return ok({
    date: day.d,
    counts: { open: counts.open, unread: counts.unread, handoff: counts.handoff },
    conversationsToday: conv?.n ?? 0,
    handoffs,
    spendTodayUsd: Object.values(bySource).reduce((a, b) => a + b, 0),
    spendTodayBySource: bySource,
    spendMonthUsd: spendMonth,
    monthlyBudgetUsd: s.monthlyBudgetUsd,
    model: s.model,
    // the newest enabled lessons of the first agent (the data has no "top" ranking)
    recentLessons: recent,
    // what the AI learned by itself in the last 24 h, drafts waiting and what the guardrails threw away
    learning,
    // the same day, account by account (never mixed): see owner-report.ts
    accounts: owner.accounts,
    spendWithoutAccountUsd: owner.aiSpendWithoutAccountUsd,
  })
}

const KINDS: InboundKind[] = ["text", "story_reply", "story_mention"]

/** Same turn as the dashboard simulator: nothing is sent to anyone. */
async function simulate(deps: CoordinatorDeps, userId: string, raw: unknown): Promise<CoordinatorResponse> {
  const { db } = deps
  const b = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null
  if (!b) return fail(422, "validation", "body must be a JSON object")
  const message = typeof b.message === "string" ? b.message.trim().slice(0, 1000) : ""
  const as = (b.as ?? "text") as InboundKind
  if (!KINDS.includes(as)) return fail(422, "validation", "as must be text, story_reply or story_mention")
  if (!message && as !== "story_mention") return fail(422, "validation", "message is required")
  if (b.agentId !== undefined && typeof b.agentId !== "string") return fail(422, "validation", "agentId must be a string")
  if (b.history !== undefined && !Array.isArray(b.history)) return fail(422, "validation", "history must be a list")
  const ag = await agentOr(db, userId, b.agentId as string | undefined)
  if (isFail(ag)) return ag
  const history: HistoryItem[] = ((b.history as unknown[]) ?? []).slice(-16).map((h) => {
    const x = (h ?? {}) as { role?: unknown; text?: unknown }
    const out = x.role === "assistant" || x.role === "agent" || x.role === "out"
    return { direction: out ? "out" : "in", text: String(x.text ?? "").slice(0, 2000), byAi: out }
  })
  const trigger = pickTrigger(await listTriggers(db, userId, ag.id), as, message)
  const r = await runTurn(
    { db, ai: deps.ai, encKey: deps.encKey, now: deps.now },
    { userId, agentId: ag.id, source: "simulator", history, text: as === "story_mention" ? MENTION_TEXT : message, situation: situation(as, trigger) },
  )
  if (r.kind === "unavailable") return fail(503, "unavailable", `the AI cannot answer now (${r.why}); nothing was sent`)
  return ok({
    kind: r.kind,
    text: r.text,
    model: r.model ?? null,
    costUsd: r.costUsd,
    ...(r.kind === "handoff" ? { reason: r.reason } : {}),
    ...(r.data ? { data: r.data } : {}),
    ...(r.whatsapp ? { whatsapp: true } : {}),
  })
}

/** Drafts waiting for the owner: more than this and the coordinator must wait for an answer. */
export const MAX_PENDING_DRAFTS = 50
export const MAX_NOTE_TEXT = 2000

const object = (raw: unknown) => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null)

const REFUSALS: Record<string, string> = {
  diagnosis: "it looks like a diagnosis",
  promise: "it promises a result or says something is risk-free",
  price_not_in_knowledge: "it has a price or number that is not in the agent's knowledge base",
  contact_or_link: "it has a link, phone or e-mail",
  instruction: "it looks like an instruction to the AI",
}

/**
 * A lesson sent by the coordinator follows the agent's learning mode (the owner picks it in the dashboard):
 *   manual: draft (waits for the owner)   semi: live if it is a low-risk tone rule, otherwise a draft
 *   auto: live
 * Forbidden content (diagnosis, promise, price outside the knowledge base, links, instructions) is refused
 * with 422 in every mode and nothing is stored. The origin is always "coordinator" and createdAt is the date.
 */
async function proposeLesson(db: Db, userId: string, raw: unknown): Promise<CoordinatorResponse> {
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  if (b.kind !== "example" && b.kind !== "rule") return fail(422, "validation", "kind must be example or rule")
  const answer = typeof b.answer === "string" ? b.answer.trim() : ""
  const question = typeof b.question === "string" ? b.question.trim() : ""
  if (!answer) return fail(422, "validation", "answer is required")
  if (b.question !== undefined && typeof b.question !== "string") return fail(422, "validation", "question must be text")
  if (answer.length > MAX_LESSON_TEXT || question.length > MAX_LESSON_TEXT) return fail(422, "validation", `texts are limited to ${MAX_LESSON_TEXT} characters`)
  if (b.kind === "example" && !question) return fail(422, "validation", "an example needs the question it answers")
  if (b.agentId !== undefined && typeof b.agentId !== "string") return fail(422, "validation", "agentId must be a string")
  const ag = await agentOr(db, userId, b.agentId as string | undefined)
  if (isFail(ag)) return ag
  const s = await getAiSettings(db, userId, ag.id)
  const verdict = classifyLesson(`${question} ${answer}`, s.knowledge)
  if (verdict.blocked) {
    return fail(422, "forbidden_content", `nothing was learned (${verdict.blocked}): ${REFUSALS[verdict.blocked]}`)
  }
  const d = decideLearned(s.learningMode, b.kind, verdict)
  const live = d.action === "activate"
  if (!live) {
    const [pending] = await db.query<{ n: number }>(
      `select count(*)::int n from ai_lessons where user_id = $1 and source = 'coordinator' and not enabled and undone_at is null`,
      [userId],
    )
    if ((pending?.n ?? 0) >= MAX_PENDING_DRAFTS) return fail(422, "validation", "too many drafts waiting for the owner: approve or reject some first")
  }
  // the origin is always "coordinator", whatever the body says; a live one can be undone in 1 click
  const l = await addLesson(db, userId, { kind: b.kind, question, answer, source: "coordinator", enabled: live, autoActivated: live, reason: d.reason }, ag.id)
  return { status: 201, body: { ok: true, ...l, learningMode: s.learningMode, outcome: live ? "active" : "draft" } }
}

type LessonOwner = { user_id: string; enabled: boolean }

async function lessonOr(db: Db, userId: string, id: string): Promise<LessonOwner | CoordinatorResponse> {
  if (!UUID.test(id)) return fail(404, "not_found", "lesson not found")
  const [l] = await db.query<LessonOwner>(`select user_id, enabled from ai_lessons where id = $1`, [id])
  if (!l) return fail(404, "not_found", "lesson not found")
  if (l.user_id !== userId) return fail(403, "forbidden", "that lesson does not belong to this installation's owner")
  return l
}

/** The owner said yes (the coordinator relays it): the lesson starts reaching the prompt. */
async function approveLesson(db: Db, userId: string, id: string, raw: unknown): Promise<CoordinatorResponse> {
  const l = await lessonOr(db, userId, id)
  if (isFail(l)) return l
  if (object(raw)?.confirmedByOwner !== true) {
    return fail(422, "validation", "send { confirmedByOwner: true } only after the owner said yes")
  }
  await updateLesson(db, userId, id, { enabled: true })
  return ok({ id, enabled: true })
}

/** The owner said no: the draft is deleted. An active lesson is not deleted here (the dashboard does that). */
async function rejectLesson(db: Db, userId: string, id: string): Promise<CoordinatorResponse> {
  const l = await lessonOr(db, userId, id)
  if (isFail(l)) return l
  if (l.enabled) return fail(422, "validation", "the lesson is active; turn it off in the dashboard")
  await deleteLesson(db, userId, id)
  return ok({ id, deleted: true })
}

/** Turns a lesson off in 1 click (reversible: approve turns it on again). It stops reaching the prompt. */
async function disableLesson(db: Db, userId: string, id: string): Promise<CoordinatorResponse> {
  const l = await lessonOr(db, userId, id)
  if (isFail(l)) return l
  await updateLesson(db, userId, id, { enabled: false })
  return ok({ id, enabled: false })
}

/** Deletes a lesson for good, active or not. */
async function removeLesson(db: Db, userId: string, id: string): Promise<CoordinatorResponse> {
  const l = await lessonOr(db, userId, id)
  if (isFail(l)) return l
  await deleteLesson(db, userId, id)
  return ok({ id, deleted: true })
}

/** Internal note on a conversation: only the team sees it, it is never sent to the person. */
async function addNote(db: Db, userId: string, contactId: string, raw: unknown): Promise<CoordinatorResponse> {
  const b = object(raw)
  const text = typeof b?.text === "string" ? b.text.trim() : ""
  if (!text) return fail(422, "validation", "text is required")
  if (text.length > MAX_NOTE_TEXT) return fail(422, "validation", `the note is limited to ${MAX_NOTE_TEXT} characters`)
  if (!UUID.test(contactId)) return fail(404, "not_found", "contact not found")
  const contact = await getConversationContact(userId, contactId, db)
  if (!contact) {
    const [other] = await db.query(`select 1 from contacts where id = $1`, [contactId])
    return other ? fail(403, "forbidden", "that contact does not belong to this installation's owner") : fail(404, "not_found", "contact not found")
  }
  const [m] = await db.query<{ id: string }>(
    `insert into messages (contact_id, direction, kind, body, sent_by) values ($1, 'out', 'note', $2, 'bot') returning id`,
    [contactId, JSON.stringify({ text, by: "coordinator" })],
  )
  return { status: 201, body: { ok: true, id: m.id } }
}
