// Coordinator API, phase B: agents and account links (see API_COORDENADOR.md).
//
//   POST   /agents                 create an agent from scratch (it starts turned off)
//   PATCH  /agents/{id}            change what the agent knows, how it talks, its mode
//   DELETE /agents/{id}            only with the owner's confirmation; never the last one
//   POST   /agents/{id}/link       an account starts being answered by this agent (owner's approval)
//   POST   /agents/{id}/unlink     the account stops being answered by this agent (owner's approval)
//
// Sensitive changes (turning an agent on, letting it learn by itself, linking or unlinking an
// account, deleting) need { confirmedByOwner: true }: the coordinator sends it only after the
// owner said yes. Every change is written to coordinator_audit with the state before and after.
// Model and monthly limit are shared by all agents and are not changed here.

import type { Db } from "./db"
import { cleanAgentName, createAgent, MAX_AGENTS, ownAgent, AGENT_NAME_MAX } from "./ai/agents"
import { getAiSettings } from "./ai/settings"
import { MAX_KNOWLEDGE } from "./ai/prompt"
import { cleanWhatsappNumber, validWhatsappNumber } from "./ai/contact-data"

export type Res = { status: number; body: unknown }
export type Actor = { userId: string; keyId: string | null; keyName: string }

const UUID = /^[0-9a-f-]{36}$/i
export const fail = (status: number, code: string, message: string): Res => ({ status, body: { ok: false, error: { code, message } } })
export const object = (raw: unknown) => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null)

type Col = { col: string; kind: "text" | "int" | "bool" | "mode"; max?: number }

/** What the coordinator may set on an agent, and the column behind each field. */
const FIELDS: Record<string, Col> = {
  name: { col: "name", kind: "text", max: AGENT_NAME_MAX },
  assistantName: { col: "assistant_name", kind: "text", max: 60 },
  businessName: { col: "business_name", kind: "text", max: 120 },
  knowledge: { col: "knowledge", kind: "text", max: MAX_KNOWLEDGE },
  tone: { col: "tone", kind: "text", max: 1000 },
  handoffMessage: { col: "handoff_message", kind: "text", max: 500 },
  whatsappNumber: { col: "whatsapp_number", kind: "text", max: 40 },
  whatsappButton: { col: "whatsapp_button", kind: "text", max: 20 },
  whatsappMessage: { col: "whatsapp_message", kind: "text", max: 500 },
  maxReplies: { col: "max_replies", kind: "int" },
  fillContacts: { col: "fill_contacts", kind: "bool" },
  answerAll: { col: "answer_all", kind: "bool" },
  answerComments: { col: "answer_comments", kind: "bool" },
  enabled: { col: "enabled", kind: "bool" },
  learningMode: { col: "learning_mode", kind: "mode" },
}
const SHARED = ["model", "fallbackModel", "monthlyBudgetUsd", "privacyStrict"]
const META = ["confirmedByOwner"]

type Patch = { set: Record<string, string | number | boolean>; sensitive: string[] }

/** Checks a body field by field. Nothing is cut silently: a text over its limit is a 422. */
function readPatch(b: Record<string, unknown>, creating: boolean): Patch | Res {
  const set: Patch["set"] = {}
  const sensitive: string[] = []
  for (const [k, v] of Object.entries(b)) {
    if (META.includes(k)) continue
    if (SHARED.includes(k)) return fail(422, "shared_setting", `${k} is shared by all agents and is not changed through this API`)
    const f = FIELDS[k]
    if (!f) return fail(422, "validation", `unknown field ${k}; allowed: ${Object.keys(FIELDS).join(", ")}`)
    if (f.kind === "text") {
      if (typeof v !== "string") return fail(422, "validation", `${k} must be text`)
      const t = k === "name" ? cleanAgentName(v) : v.trim()
      if (f.max && v.trim().length > f.max) return fail(422, "validation", `${k} is limited to ${f.max} characters`)
      if (k === "name" && !t) return fail(422, "validation", "name cannot be empty")
      if (k === "whatsappNumber") {
        const n = cleanWhatsappNumber(t)
        if (n && !validWhatsappNumber(n)) return fail(422, "validation", "whatsappNumber must have 10 to 15 digits with the country code")
        set[k] = n
      } else set[k] = t
    } else if (f.kind === "int") {
      if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 50) return fail(422, "validation", `${k} must be a whole number from 0 to 50`)
      set[k] = v
    } else if (f.kind === "bool") {
      if (typeof v !== "boolean") return fail(422, "validation", `${k} must be true or false`)
      set[k] = v
    } else {
      if (v !== "manual" && v !== "semi" && v !== "auto") return fail(422, "validation", "learningMode must be manual, semi or auto")
      set[k] = v
    }
  }
  if (creating && "enabled" in set) return fail(422, "validation", "a new agent starts turned off; turn it on with PATCH after the owner says yes")
  // turning the AI on and letting it learn by itself are the owner's call; turning off and going back to manual are not
  if (set.enabled === true) sensitive.push("enabled")
  // answering every comment in public speaks for the business
  if (set.answerComments === true) sensitive.push("answerComments")
  if (set.learningMode === "semi" || set.learningMode === "auto") sensitive.push("learningMode")
  return { set, sensitive }
}

export const isRes = (x: unknown): x is Res => typeof x === "object" && x !== null && "status" in x && "body" in x

const SNAPSHOT_COLS = Object.entries(FIELDS)
  .map(([k, f]) => `${f.col} "${k}"`)
  .join(", ")

async function snapshot(db: Db, agentId: string): Promise<Record<string, unknown> | null> {
  const [r] = await db.query(`select ${SNAPSHOT_COLS} from ai_agents where id = $1`, [agentId])
  if (!r) return null
  // the knowledge base can be long: the log keeps its size, not the text
  return { ...r, knowledge: undefined, knowledgeLength: String(r.knowledge ?? "").length }
}

export async function audit(
  db: Db,
  a: Actor,
  e: { action: string; targetType: string; targetId: string | null; before?: unknown; after?: unknown; confirmed?: boolean },
) {
  await db.query(
    `insert into coordinator_audit (user_id, key_id, key_name, action, target_type, target_id, before, after, confirmed_by_owner)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [a.userId, a.keyId, a.keyName, e.action, e.targetType, e.targetId, e.before === undefined ? null : JSON.stringify(e.before), e.after === undefined ? null : JSON.stringify(e.after), Boolean(e.confirmed)],
  )
}

async function applyPatch(db: Db, agentId: string, set: Patch["set"]) {
  const keys = Object.keys(set)
  if (!keys.length) return
  const sql = keys.map((k, i) => `${FIELDS[k].col} = $${i + 2}`).join(", ")
  await db.query(`update ai_agents set ${sql} where id = $1`, [agentId, ...keys.map((k) => set[k])])
}

async function agentView(db: Db, userId: string, id: string) {
  const [row] = await db.query<{ name: string }>(`select name from ai_agents where id = $1`, [id])
  const s = await getAiSettings(db, userId, id)
  const accounts = await db.query<{ id: string; username: string }>(`select id, username from ig_accounts where ai_agent_id = $1 order by created_at`, [id])
  return { id, name: row?.name ?? "", ...s, accounts }
}

export async function agentOr(db: Db, userId: string, raw: string): Promise<{ id: string } | Res> {
  const id = UUID.test(raw) ? await ownAgent(db, userId, raw) : null
  if (id === raw) return { id }
  if (UUID.test(raw)) {
    const [other] = await db.query(`select 1 from ai_agents where id = $1`, [raw])
    if (other) return fail(403, "forbidden", "that agent does not belong to this installation's owner")
  }
  return fail(404, "not_found", "agent not found")
}

export const needsOwner = (fields: string[]) =>
  fail(422, "owner_confirmation_required", `${fields.join(" and ")} need the owner's yes: send { confirmedByOwner: true } only after the owner said yes`)

export async function createAgentApi(db: Db, a: Actor, raw: unknown): Promise<Res> {
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  if (typeof b.name !== "string" || !cleanAgentName(b.name)) return fail(422, "validation", "name is required")
  const p = readPatch(b, true)
  if (isRes(p)) return p
  if (p.sensitive.length && b.confirmedByOwner !== true) return needsOwner(p.sensitive)
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from ai_agents where user_id = $1`, [a.userId])
  if (n >= MAX_AGENTS) return fail(422, "limit", `at most ${MAX_AGENTS} agents`)
  // always from scratch: never a copy of another agent's knowledge base
  const id = await createAgent(db, a.userId, String(p.set.name))
  await applyPatch(db, id, p.set)
  const after = await snapshot(db, id)
  await audit(db, a, { action: "agent.create", targetType: "agent", targetId: id, after, confirmed: b.confirmedByOwner === true })
  return { status: 201, body: { ok: true, agent: await agentView(db, a.userId, id) } }
}

export async function updateAgentApi(db: Db, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawId)
  if (isRes(ag)) return ag
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  const p = readPatch(b, false)
  if (isRes(p)) return p
  if (!Object.keys(p.set).length) return fail(422, "validation", "nothing to change")
  if (p.sensitive.length && b.confirmedByOwner !== true) return needsOwner(p.sensitive)
  const before = await snapshot(db, ag.id)
  await applyPatch(db, ag.id, p.set)
  const after = await snapshot(db, ag.id)
  await audit(db, a, { action: "agent.update", targetType: "agent", targetId: ag.id, before, after, confirmed: b.confirmedByOwner === true })
  return { status: 200, body: { ok: true, agent: await agentView(db, a.userId, ag.id) } }
}

export async function deleteAgentApi(db: Db, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawId)
  if (isRes(ag)) return ag
  if (object(raw)?.confirmedByOwner !== true) return needsOwner(["deleting an agent"])
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from ai_agents where user_id = $1`, [a.userId])
  if (n <= 1) return fail(422, "last_agent", "the last agent cannot be deleted")
  const before = await snapshot(db, ag.id)
  const accounts = await db.query<{ id: string; username: string }>(`select id, username from ig_accounts where ai_agent_id = $1`, [ag.id])
  await db.query(`delete from ai_agents where id = $1 and user_id = $2`, [ag.id, a.userId])
  await audit(db, a, { action: "agent.delete", targetType: "agent", targetId: ag.id, before: { ...before, accounts }, confirmed: true })
  // its accounts stay connected, with no AI, until the owner links another agent
  return { status: 200, body: { ok: true, id: ag.id, deleted: true, accountsLeftWithoutAi: accounts } }
}

async function accountOr(db: Db, userId: string, raw: unknown) {
  if (typeof raw !== "string" || !UUID.test(raw)) return fail(422, "validation", "accountId is required (see GET /accounts)")
  const [acc] = await db.query<{ id: string; user_id: string; username: string; ai_agent_id: string | null }>(
    `select id, user_id, username, ai_agent_id from ig_accounts where id = $1`,
    [raw],
  )
  if (!acc) return fail(404, "not_found", "account not found")
  if (acc.user_id !== userId) return fail(403, "forbidden", "that account does not belong to this installation's owner")
  return acc
}

/**
 * One account is answered by one agent at a time. Linking an account that another agent
 * answers moves it, and needs { replace: true } on top of the owner's yes.
 */
export async function linkAccountApi(db: Db, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawId)
  if (isRes(ag)) return ag
  const b = object(raw) ?? {}
  const acc = await accountOr(db, a.userId, b.accountId)
  if (isRes(acc)) return acc
  if (b.confirmedByOwner !== true) return needsOwner(["linking an account to an agent"])
  if (acc.ai_agent_id === ag.id) return { status: 200, body: { ok: true, accountId: acc.id, agentId: ag.id, changed: false } }
  if (acc.ai_agent_id && b.replace !== true) {
    return fail(409, "account_linked_elsewhere", "another agent answers this account; send { replace: true } with the owner's yes to move it")
  }
  await db.query(`update ig_accounts set ai_agent_id = $2 where id = $1`, [acc.id, ag.id])
  await audit(db, a, {
    action: "agent.link",
    targetType: "account",
    targetId: acc.id,
    before: { agentId: acc.ai_agent_id },
    after: { agentId: ag.id },
    confirmed: true,
  })
  return { status: 200, body: { ok: true, accountId: acc.id, agentId: ag.id, changed: true, previousAgentId: acc.ai_agent_id } }
}

export async function unlinkAccountApi(db: Db, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawId)
  if (isRes(ag)) return ag
  const b = object(raw) ?? {}
  const acc = await accountOr(db, a.userId, b.accountId)
  if (isRes(acc)) return acc
  if (b.confirmedByOwner !== true) return needsOwner(["unlinking an account"])
  if (acc.ai_agent_id !== ag.id) return fail(409, "not_linked", "this agent does not answer that account")
  await db.query(`update ig_accounts set ai_agent_id = null where id = $1`, [acc.id])
  await audit(db, a, { action: "agent.unlink", targetType: "account", targetId: acc.id, before: { agentId: ag.id }, after: { agentId: null }, confirmed: true })
  return { status: 200, body: { ok: true, accountId: acc.id, agentId: null } }
}
