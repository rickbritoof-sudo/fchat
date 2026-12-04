// Coordinator API, phase C2: the AI triggers of an agent (see API_COORDENADOR.md).
//
//   POST   /agents/{id}/triggers          create a trigger (it starts turned off)
//   PATCH  /agents/{id}/triggers/{tid}    change it; turning it on needs the owner's yes
//   DELETE /agents/{id}/triggers/{tid}    remove it
//
// Nothing is cut silently: a value over a limit is a 422. The instruction is the team's own
// words: it is checked with the same rules as learned lessons, so the coordinator cannot make
// the AI promise results, diagnose, quote a price that is not in the knowledge base, or carry
// links and phone numbers in free text (a link goes in linkUrl). Every change is audited.

import type { Db } from "./db"
import { normalizeKeyword } from "@/lib/keywords"
import { classifyLesson } from "./ai/guardrails"
import { LINK_TITLE_MAX, listTriggers, MAX_INSTRUCTION, MAX_KEYWORDS, MAX_TRIGGERS, validLink, type AiTrigger, type TriggerKind } from "./ai/triggers"
import { agentOr, audit, fail, isRes, needsOwner, object, type Actor, type Res } from "./coordinator-agents"

const UUID = /^[0-9a-f-]{36}$/i
const KINDS: TriggerKind[] = ["keyword", "story_reply", "story_mention"]
const FIELDS = ["kind", "keywords", "instruction", "linkTitle", "linkUrl", "enabled", "confirmedByOwner"]

type Values = { keywords?: string[]; instruction?: string; linkTitle?: string; linkUrl?: string; enabled?: boolean }

const BLOCKED: Record<string, string> = {
  instruction: "the instruction cannot tell the AI to ignore its rules or act as something else",
  contact_or_link: "links, phones, e-mails and @handles do not go in the instruction; send the link in linkUrl",
  promise: "the instruction cannot promise results (guarantee, no pain, cure...)",
  diagnosis: "the instruction cannot diagnose or tell what a person has",
  price_not_in_knowledge: "a price in the instruction must already be written in the agent's knowledge base",
}

/** Validates the fields present in the body; `creating` makes instruction (and keywords for a keyword trigger) required. */
function read(b: Record<string, unknown>, kind: TriggerKind, creating: boolean, knowledge: string): Values | Res {
  for (const k of Object.keys(b)) if (!FIELDS.includes(k)) return fail(422, "validation", `unknown field ${k}; allowed: ${FIELDS.join(", ")}`)
  const v: Values = {}
  if ("keywords" in b) {
    if (kind !== "keyword") return fail(422, "validation", "only a keyword trigger has keywords")
    if (!Array.isArray(b.keywords) || b.keywords.some((x) => typeof x !== "string")) return fail(422, "validation", "keywords must be a list of texts")
    const words = [...new Set((b.keywords as string[]).map(normalizeKeyword).filter(Boolean))]
    if (!words.length) return fail(422, "validation", "a keyword trigger needs at least one keyword")
    if (words.length > MAX_KEYWORDS) return fail(422, "limit", `at most ${MAX_KEYWORDS} keywords per trigger`)
    v.keywords = words
  } else if (creating && kind === "keyword") return fail(422, "validation", "keywords are required")
  if ("instruction" in b) {
    if (typeof b.instruction !== "string" || !b.instruction.trim()) return fail(422, "validation", "instruction is required: tell the AI what to do in this case")
    const t = b.instruction.trim()
    if (t.length > MAX_INSTRUCTION) return fail(422, "limit", `instruction is limited to ${MAX_INSTRUCTION} characters`)
    const verdict = classifyLesson(t, knowledge)
    if (verdict.blocked) return fail(422, "forbidden_content", BLOCKED[verdict.blocked])
    v.instruction = t
  } else if (creating) return fail(422, "validation", "instruction is required: tell the AI what to do in this case")
  if ("linkUrl" in b) {
    if (typeof b.linkUrl !== "string") return fail(422, "validation", "linkUrl must be text")
    const url = b.linkUrl.trim()
    if (url && !validLink(url)) return fail(422, "validation", "linkUrl must be a full https:// address")
    v.linkUrl = url
  }
  if ("linkTitle" in b) {
    if (typeof b.linkTitle !== "string") return fail(422, "validation", "linkTitle must be text")
    if (b.linkTitle.trim().length > LINK_TITLE_MAX) return fail(422, "limit", `linkTitle is limited to ${LINK_TITLE_MAX} characters`)
    v.linkTitle = b.linkTitle.trim()
  }
  if ("enabled" in b) {
    if (typeof b.enabled !== "boolean") return fail(422, "validation", "enabled must be true or false")
    v.enabled = b.enabled
  }
  return v
}

/** A keyword already used by another keyword trigger of the same agent: the oldest would always win. */
function conflict(all: AiTrigger[], keywords: string[], exceptId: string | null): Res | null {
  for (const t of all) {
    if (t.kind !== "keyword" || t.id === exceptId) continue
    const same = keywords.filter((k) => t.keywords.includes(k))
    if (same.length) return fail(422, "keyword_conflict", `«${same.join("», «")}» already fires trigger ${t.id}`)
  }
  return null
}

function linkCheck(url: string, title: string): Res | null {
  if (url && !title) return fail(422, "validation", "linkTitle is required with linkUrl (the button text)")
  return null
}

async function knowledgeOf(db: Db, agentId: string) {
  const [r] = await db.query<{ knowledge: string | null }>(`select knowledge from ai_agents where id = $1`, [agentId])
  return r?.knowledge ?? ""
}

async function triggerView(db: Db, userId: string, agentId: string, id: string) {
  return (await listTriggers(db, userId, agentId)).find((t) => t.id === id) ?? null
}

const snap = (t: AiTrigger | null) => (t ? { kind: t.kind, keywords: t.keywords, instruction: t.instruction, linkTitle: t.linkTitle, linkUrl: t.linkUrl, enabled: t.enabled } : null)

export async function createTriggerApi(db: Db, a: Actor, rawAgent: string, raw: unknown): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawAgent)
  if (isRes(ag)) return ag
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  const kind = (b.kind ?? "keyword") as TriggerKind
  if (!KINDS.includes(kind)) return fail(422, "validation", `kind must be ${KINDS.join(", ")}`)
  const v = read(b, kind, true, await knowledgeOf(db, ag.id))
  if (isRes(v)) return v
  const url = v.linkUrl ?? ""
  const title = url ? (v.linkTitle ?? "") : ""
  const bad = linkCheck(url, title)
  if (bad) return bad
  if (v.enabled && b.confirmedByOwner !== true) return needsOwner(["turning a trigger on"])
  const all = await listTriggers(db, a.userId, ag.id)
  if (kind === "keyword") {
    if (all.filter((t) => t.kind === "keyword").length >= MAX_TRIGGERS) return fail(422, "limit", `at most ${MAX_TRIGGERS} keyword triggers per agent`)
    const c = conflict(all, v.keywords ?? [], null)
    if (c) return c
  } else if (all.some((t) => t.kind === kind)) {
    return fail(409, "trigger_exists", `this agent already has its ${kind} trigger; change it with PATCH`)
  }
  // a new trigger starts turned off unless the owner already said yes
  const [r] = await db.query<{ id: string }>(
    `insert into ai_triggers (user_id, agent_id, kind, keywords, instruction, link_title, link_url, enabled)
     values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`,
    [a.userId, ag.id, kind, v.keywords ?? [], v.instruction, title, url, v.enabled === true],
  )
  const after = await triggerView(db, a.userId, ag.id, r.id)
  await audit(db, a, { action: "trigger.create", targetType: "trigger", targetId: r.id, after: snap(after), confirmed: b.confirmedByOwner === true })
  return { status: 201, body: { ok: true, trigger: after } }
}

async function triggerOr(db: Db, a: Actor, rawAgent: string, rawId: string): Promise<{ agentId: string; t: AiTrigger } | Res> {
  const ag = await agentOr(db, a.userId, rawAgent)
  if (isRes(ag)) return ag
  if (!UUID.test(rawId)) return fail(404, "not_found", "trigger not found")
  const t = await triggerView(db, a.userId, ag.id, rawId)
  if (!t) return fail(404, "not_found", "trigger not found in this agent")
  return { agentId: ag.id, t }
}

export async function updateTriggerApi(db: Db, a: Actor, rawAgent: string, rawId: string, raw: unknown): Promise<Res> {
  const found = await triggerOr(db, a, rawAgent, rawId)
  if (isRes(found)) return found
  const { agentId, t } = found
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  if ("kind" in b && b.kind !== t.kind) return fail(422, "validation", "the kind of a trigger does not change; create another one")
  const v = read(b, t.kind, false, await knowledgeOf(db, agentId))
  if (isRes(v)) return v
  if (!Object.keys(v).length) return fail(422, "validation", "nothing to change")
  const url = v.linkUrl ?? t.linkUrl
  const title = url ? (v.linkTitle ?? t.linkTitle) : ""
  const bad = linkCheck(url, title)
  if (bad) return bad
  // turning on is the owner's call; turning off is not
  if (v.enabled === true && !t.enabled && b.confirmedByOwner !== true) return needsOwner(["turning a trigger on"])
  if (v.keywords) {
    const c = conflict(await listTriggers(db, a.userId, agentId), v.keywords, t.id)
    if (c) return c
  }
  await db.query(
    `update ai_triggers set keywords = $3, instruction = $4, link_title = $5, link_url = $6, enabled = $7 where id = $1 and agent_id = $2`,
    [t.id, agentId, v.keywords ?? t.keywords, v.instruction ?? t.instruction, title, url, v.enabled ?? t.enabled],
  )
  const after = await triggerView(db, a.userId, agentId, t.id)
  await audit(db, a, { action: "trigger.update", targetType: "trigger", targetId: t.id, before: snap(t), after: snap(after), confirmed: b.confirmedByOwner === true })
  return { status: 200, body: { ok: true, trigger: after } }
}

export async function deleteTriggerApi(db: Db, a: Actor, rawAgent: string, rawId: string): Promise<Res> {
  const found = await triggerOr(db, a, rawAgent, rawId)
  if (isRes(found)) return found
  const { agentId, t } = found
  await db.query(`delete from ai_triggers where id = $1 and agent_id = $2`, [t.id, agentId])
  await audit(db, a, { action: "trigger.delete", targetType: "trigger", targetId: t.id, before: snap(t) })
  return { status: 200, body: { ok: true, id: t.id, deleted: true } }
}
