// Skills written in the dashboard (the owner is the one clicking, so no extra approval step
// except the delete confirmation in the screen) plus the version history shared with the
// coordinator API: every saved text of a skill is kept by version so it can be restored.

import type { Db } from "../db"
import { librarySkill, SKILL_LIBRARY } from "./skill-library"
import { classifyLesson } from "./guardrails"
import { MAX_SKILL_BODY, MAX_SKILLS_PER_AGENT, SKILL_DESCRIPTION_MAX, SKILL_NAME, SKILL_NAME_MAX } from "./skills"

export type SkillRow = { id: string; name: string; description: string; body: string; enabled: boolean; version: number }
/** A skill as the panel lists it: where it came from, and whether the library has a newer version. */
export type SkillListed = SkillRow & { libraryName: string | null; libraryVersion: number | null; outdated: boolean }
export type SkillVersion = { version: number; description: string; body: string; createdAt: Date }

export type SkillError = "name" | "description" | "body" | "rules" | "exists" | "limit" | "not_found" | "version"
export type SkillResult = { ok: true; skill: SkillRow } | { ok: false; error: SkillError }

const COLS = "id, name, description, body, enabled, version"

/** Keeps the text of this version (or refreshes it when the same version is saved again). */
export async function recordVersion(db: Db, s: Pick<SkillRow, "id" | "version" | "description" | "body">) {
  await db.query(
    `insert into ai_skill_versions (skill_id, version, description, body) values ($1,$2,$3,$4)
     on conflict (skill_id, version) do update set description = excluded.description, body = excluded.body`,
    [s.id, s.version, s.description, s.body],
  )
}

export async function listSkillRows(db: Db, agentId: string): Promise<SkillRow[]> {
  return db.query<SkillRow>(`select ${COLS} from ai_skills where agent_id = $1 order by name`, [agentId])
}

export async function listSkillsListed(db: Db, agentId: string): Promise<SkillListed[]> {
  const rows = await db.query<SkillRow & { library_name: string | null; library_version: number | null }>(
    `select ${COLS}, library_name, library_version from ai_skills where agent_id = $1 order by name`,
    [agentId],
  )
  return rows.map(({ library_name, library_version, ...r }) => {
    const lib = library_name ? librarySkill(library_name) : null
    return { ...r, libraryName: library_name, libraryVersion: library_version, outdated: !!lib && lib.version > (library_version ?? 0) }
  })
}

/** Copies a library skill into the agent, turned off so the owner reads it first. */
export async function installFromLibrary(db: Db, agentId: string, libraryName: string): Promise<SkillResult> {
  const lib = librarySkill(libraryName)
  if (!lib) return { ok: false, error: "not_found" }
  const r = await createSkill(db, agentId, { name: lib.name, description: lib.description, body: lib.body, enabled: false })
  if (!r.ok) return r
  await db.query(`update ai_skills set library_name = $2, library_version = $3 where id = $1`, [r.skill.id, lib.name, lib.version])
  return r
}

/** Brings an installed skill to the library's current text. The old text stays in the history. */
export async function updateFromLibrary(db: Db, agentId: string, skillId: string): Promise<SkillResult> {
  const [cur] = await db.query<{ library_name: string | null }>(`select library_name from ai_skills where id = $1 and agent_id = $2`, [skillId, agentId])
  const lib = cur?.library_name ? librarySkill(cur.library_name) : null
  if (!lib) return { ok: false, error: "not_found" }
  const r = await updateSkill(db, agentId, skillId, { description: lib.description, body: lib.body })
  if (r.ok) await db.query(`update ai_skills set library_version = $2 where id = $1`, [skillId, lib.version])
  return r
}

export { SKILL_LIBRARY }

/** Which of the checks failed, if any. Nothing is cut: a value over a limit is an error. */
export function checkSkillText(v: { description: string; body: string }): SkillError | null {
  const d = v.description.trim()
  if (!d || d.length > SKILL_DESCRIPTION_MAX) return "description"
  const b = v.body.trim()
  if (!b || b.length > MAX_SKILL_BODY) return "body"
  // only the "ignore your rules" check: a skill legitimately lists what never to say
  if (classifyLesson(b).blocked === "instruction") return "rules"
  return null
}

export async function createSkill(
  db: Db,
  agentId: string,
  v: { name: string; description: string; body: string; enabled?: boolean },
): Promise<SkillResult> {
  if (!SKILL_NAME.test(v.name) || v.name.length > SKILL_NAME_MAX) return { ok: false, error: "name" }
  const bad = checkSkillText(v)
  if (bad) return { ok: false, error: bad }
  const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from ai_skills where agent_id = $1`, [agentId])
  if (n >= MAX_SKILLS_PER_AGENT) return { ok: false, error: "limit" }
  const [dup] = await db.query(`select 1 from ai_skills where agent_id = $1 and name = $2`, [agentId, v.name])
  if (dup) return { ok: false, error: "exists" }
  const [r] = await db.query<SkillRow>(
    `insert into ai_skills (agent_id, name, description, body, enabled) values ($1,$2,$3,$4,$5) returning ${COLS}`,
    [agentId, v.name, v.description.trim(), v.body.trim(), v.enabled ?? true],
  )
  await recordVersion(db, r)
  return { ok: true, skill: r }
}

/** Changes the text (the version goes up when it changed) and/or turns the skill on or off. */
export async function updateSkill(
  db: Db,
  agentId: string,
  id: string,
  patch: { description?: string; body?: string; enabled?: boolean },
): Promise<SkillResult> {
  const [cur] = await db.query<SkillRow>(`select ${COLS} from ai_skills where id = $1 and agent_id = $2`, [id, agentId])
  if (!cur) return { ok: false, error: "not_found" }
  const description = (patch.description ?? cur.description).trim()
  const body = (patch.body ?? cur.body).trim()
  if (patch.description !== undefined || patch.body !== undefined) {
    const bad = checkSkillText({ description, body })
    if (bad) return { ok: false, error: bad }
  }
  const changed = description !== cur.description || body !== cur.body
  const [r] = await db.query<SkillRow>(
    `update ai_skills set description = $3, body = $4, enabled = $5, version = version + $6
     where id = $1 and agent_id = $2 returning ${COLS}`,
    [id, agentId, description, body, patch.enabled ?? cur.enabled, changed ? 1 : 0],
  )
  if (changed) await recordVersion(db, r)
  return { ok: true, skill: r }
}

export async function deleteSkill(db: Db, agentId: string, id: string): Promise<boolean> {
  const rows = await db.query(`delete from ai_skills where id = $1 and agent_id = $2 returning id`, [id, agentId])
  return rows.length > 0
}

export async function listVersions(db: Db, agentId: string, skillId: string): Promise<SkillVersion[]> {
  const rows = await db.query<{ version: number; description: string; body: string; created_at: Date }>(
    `select v.version, v.description, v.body, v.created_at from ai_skill_versions v
     join ai_skills s on s.id = v.skill_id where s.id = $1 and s.agent_id = $2 order by v.version desc limit 50`,
    [skillId, agentId],
  )
  return rows.map((r) => ({ version: r.version, description: r.description, body: r.body, createdAt: r.created_at }))
}

/** Restoring writes the old text as a NEW version (the history only grows). */
export async function restoreVersion(db: Db, agentId: string, skillId: string, version: number): Promise<SkillResult> {
  const [v] = await db.query<{ description: string; body: string }>(
    `select v.description, v.body from ai_skill_versions v join ai_skills s on s.id = v.skill_id
     where s.id = $1 and s.agent_id = $2 and v.version = $3`,
    [skillId, agentId, version],
  )
  if (!v) return { ok: false, error: "version" }
  return updateSkill(db, agentId, skillId, { description: v.description, body: v.body })
}
