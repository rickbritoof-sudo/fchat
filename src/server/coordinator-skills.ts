// Coordinator API, phase 4: the skills of an agent (see API_COORDENADOR.md).
//
//   GET    /agents/{id}/skills                    list (no bodies)
//   GET    /agents/{id}/skills/{name}             one skill, with its body
//   POST   /agents/{id}/skills                    create (born turned off)
//   PATCH  /agents/{id}/skills/{name}             change description, body, on/off, learning mode
//   POST   /agents/{id}/skills/{name}/disable     turn off (no approval needed)
//   DELETE /agents/{id}/skills/{name}             only with the owner's confirmation
//
// A skill changes how the AI answers real people, so what goes live needs the owner's yes:
// turning a skill on, editing one that is on, and letting a skill learn by itself. Turning off
// does not. Nothing is cut silently: a value over a limit is a 422. Always filtered by the
// agent, and the agent by the owner. Every change is audited (sizes, never the text).

import type { Db } from "./db"
import { classifyLesson, cleanLearningMode, LEARNING_MODES, type LearningMode } from "./ai/guardrails"
import { MAX_SKILL_BODY, MAX_SKILLS_PER_AGENT, SKILL_DESCRIPTION_MAX, SKILL_NAME, SKILL_NAME_MAX } from "./ai/skills"
import { recordVersion } from "./ai/skills-admin"
import { agentOr, audit, fail, isRes, needsOwner, object, type Actor, type Res } from "./coordinator-agents"

export { MAX_SKILLS_PER_AGENT }
const NAME = SKILL_NAME
const NAME_MAX = SKILL_NAME_MAX
const DESCRIPTION_MAX = SKILL_DESCRIPTION_MAX
const FIELDS = ["name", "description", "body", "enabled", "learningMode", "confirmedByOwner"]

type Row = {
  id: string
  name: string
  description: string
  body: string
  enabled: boolean
  version: number
  learning_mode: LearningMode | null
  created_at: Date
  updated_at: Date
}
const COLS = "id, name, description, body, enabled, version, learning_mode, created_at, updated_at"

const view = (r: Row, withBody: boolean) => ({
  name: r.name,
  description: r.description,
  enabled: r.enabled,
  version: r.version,
  learningMode: r.learning_mode,
  bodyLength: r.body.length,
  ...(withBody ? { body: r.body } : {}),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
})
// the log keeps sizes and the version, not the text
const snap = (r: Row | null) =>
  r ? { name: r.name, enabled: r.enabled, version: r.version, learningMode: r.learning_mode, descriptionLength: r.description.length, bodyLength: r.body.length } : null

async function find(db: Db, agentId: string, name: string): Promise<Row | null> {
  if (!NAME.test(name) || name.length > NAME_MAX) return null
  const [r] = await db.query<Row>(`select ${COLS} from ai_skills where agent_id = $1 and name = $2`, [agentId, name])
  return r ?? null
}

type Values = { name?: string; description?: string; body?: string; enabled?: boolean; learningMode?: LearningMode | null }

function read(b: Record<string, unknown>, creating: boolean): Values | Res {
  for (const k of Object.keys(b)) if (!FIELDS.includes(k)) return fail(422, "validation", `unknown field ${k}; allowed: ${FIELDS.join(", ")}`)
  const v: Values = {}
  if ("name" in b) {
    if (!creating) return fail(422, "validation", "the name of a skill does not change; create another one")
    if (typeof b.name !== "string" || !NAME.test(b.name) || b.name.length > NAME_MAX) {
      return fail(422, "validation", `name must be lowercase words joined by hyphens, at most ${NAME_MAX} characters`)
    }
    v.name = b.name
  } else if (creating) return fail(422, "validation", "name is required")
  if ("description" in b) {
    if (typeof b.description !== "string" || !b.description.trim()) return fail(422, "validation", "description is required: say what the skill does and when to use it")
    if (b.description.trim().length > DESCRIPTION_MAX) return fail(422, "limit", `description is limited to ${DESCRIPTION_MAX} characters`)
    v.description = b.description.trim()
  } else if (creating) return fail(422, "validation", "description is required: say what the skill does and when to use it")
  if ("body" in b) {
    if (typeof b.body !== "string" || !b.body.trim()) return fail(422, "validation", "body is required")
    const t = b.body.trim()
    if (t.length > MAX_SKILL_BODY) return fail(422, "limit", `body is limited to ${MAX_SKILL_BODY} characters (about 5,000 tokens); split it into two skills`)
    // only the "ignore your rules / act as something else" check: a skill legitimately lists what never to say
    if (classifyLesson(t).blocked === "instruction") return fail(422, "forbidden_content", "the body cannot tell the AI to ignore its rules or act as something else")
    v.body = t
  } else if (creating) return fail(422, "validation", "body is required")
  if ("enabled" in b) {
    if (typeof b.enabled !== "boolean") return fail(422, "validation", "enabled must be true or false")
    v.enabled = b.enabled
  }
  if ("learningMode" in b) {
    if (b.learningMode !== null && !LEARNING_MODES.includes(b.learningMode as LearningMode)) {
      return fail(422, "validation", `learningMode must be null (follow the agent) or ${LEARNING_MODES.join(", ")}`)
    }
    v.learningMode = b.learningMode === null ? null : cleanLearningMode(b.learningMode)
  }
  return v
}

export async function skillsRead(db: Db, userId: string, rawAgent: string, name?: string): Promise<Res> {
  const ag = await agentOr(db, userId, rawAgent)
  if (isRes(ag)) return ag
  if (name !== undefined) {
    const r = await find(db, ag.id, name)
    return r ? { status: 200, body: { ok: true, skill: view(r, true) } } : fail(404, "not_found", "skill not found in this agent")
  }
  const rows = await db.query<Row>(`select ${COLS} from ai_skills where agent_id = $1 order by name`, [ag.id])
  return { status: 200, body: { ok: true, skills: rows.map((r) => view(r, false)) } }
}

export async function createSkillApi(db: Db, a: Actor, rawAgent: string, raw: unknown): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawAgent)
  if (isRes(ag)) return ag
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  const v = read(b, true)
  if (isRes(v)) return v
  const sensitive = [...(v.enabled ? ["turning a skill on"] : []), ...(v.learningMode && v.learningMode !== "manual" ? ["letting a skill learn by itself"] : [])]
  if (sensitive.length && b.confirmedByOwner !== true) return needsOwner(sensitive)
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from ai_skills where agent_id = $1`, [ag.id])
  if (n >= MAX_SKILLS_PER_AGENT) return fail(422, "limit", `at most ${MAX_SKILLS_PER_AGENT} skills per agent`)
  if (await find(db, ag.id, v.name!)) return fail(409, "skill_exists", "this agent already has a skill with that name; change it with PATCH")
  // born turned off unless the owner already said yes
  const [r] = await db.query<Row>(
    `insert into ai_skills (agent_id, name, description, body, enabled, learning_mode) values ($1,$2,$3,$4,$5,$6) returning ${COLS}`,
    [ag.id, v.name, v.description, v.body, v.enabled === true, v.learningMode ?? null],
  )
  await recordVersion(db, r)
  await audit(db, a, { action: "skill.create", targetType: "skill", targetId: r.id, after: snap(r), confirmed: b.confirmedByOwner === true })
  return { status: 201, body: { ok: true, skill: view(r, true) } }
}

export async function updateSkillApi(db: Db, a: Actor, rawAgent: string, name: string, raw: unknown): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawAgent)
  if (isRes(ag)) return ag
  const before = await find(db, ag.id, name)
  if (!before) return fail(404, "not_found", "skill not found in this agent")
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  const v = read(b, false)
  if (isRes(v)) return v
  if (!Object.keys(v).length) return fail(422, "validation", "nothing to change")
  const changesText = (v.description !== undefined && v.description !== before.description) || (v.body !== undefined && v.body !== before.body)
  const sensitive = [
    ...(v.enabled === true && !before.enabled ? ["turning a skill on"] : []),
    ...(changesText && before.enabled && v.enabled !== false ? ["editing a skill that is turned on"] : []),
    ...(v.learningMode && v.learningMode !== "manual" && v.learningMode !== before.learning_mode ? ["letting a skill learn by itself"] : []),
  ]
  if (sensitive.length && b.confirmedByOwner !== true) return needsOwner(sensitive)
  const [r] = await db.query<Row>(
    `update ai_skills set description = $3, body = $4, enabled = $5, learning_mode = $6, version = version + $7
     where id = $1 and agent_id = $2 returning ${COLS}`,
    [
      before.id,
      ag.id,
      v.description ?? before.description,
      v.body ?? before.body,
      v.enabled ?? before.enabled,
      "learningMode" in v ? v.learningMode : before.learning_mode,
      changesText ? 1 : 0,
    ],
  )
  await recordVersion(db, r)
  await audit(db, a, { action: "skill.update", targetType: "skill", targetId: r.id, before: snap(before), after: snap(r), confirmed: b.confirmedByOwner === true })
  return { status: 200, body: { ok: true, skill: view(r, true) } }
}

export async function disableSkillApi(db: Db, a: Actor, rawAgent: string, name: string): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawAgent)
  if (isRes(ag)) return ag
  const before = await find(db, ag.id, name)
  if (!before) return fail(404, "not_found", "skill not found in this agent")
  const [r] = await db.query<Row>(`update ai_skills set enabled = false where id = $1 and agent_id = $2 returning ${COLS}`, [before.id, ag.id])
  await audit(db, a, { action: "skill.disable", targetType: "skill", targetId: r.id, before: snap(before), after: snap(r) })
  return { status: 200, body: { ok: true, skill: view(r, false) } }
}

export async function deleteSkillApi(db: Db, a: Actor, rawAgent: string, name: string, raw: unknown): Promise<Res> {
  const ag = await agentOr(db, a.userId, rawAgent)
  if (isRes(ag)) return ag
  const before = await find(db, ag.id, name)
  if (!before) return fail(404, "not_found", "skill not found in this agent")
  if (object(raw)?.confirmedByOwner !== true) return needsOwner(["deleting a skill"])
  await db.query(`delete from ai_skills where id = $1 and agent_id = $2`, [before.id, ag.id])
  await audit(db, a, { action: "skill.delete", targetType: "skill", targetId: before.id, before: snap(before), confirmed: true })
  // its lessons stay as loose lessons of the agent (skill_id goes to null)
  return { status: 200, body: { ok: true, name, deleted: true } }
}
