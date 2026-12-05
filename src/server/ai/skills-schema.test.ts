import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"

describe("ai_skills migration", () => {
  let db: Db
  let userId: string
  let agentA: string
  let agentB: string

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    const ids = await db.query<{ id: string }>(`insert into ai_agents (user_id, name) values ($1,'A'),($1,'B') returning id`, [userId])
    agentA = ids[0].id
    agentB = ids[1].id
  })

  const addSkill = (agent: string, name: string, extra = "") =>
    db.query<{ id: string }>(
      `insert into ai_skills (agent_id, name, description${extra ? ", " + extra.split("=")[0] : ""}) values ($1,$2,'faz X; use quando Y'${extra ? ", " + extra.split("=")[1] : ""}) returning id`,
      [agent, name],
    )

  it("has the defaults: enabled, version 1, follows the agent's learning mode", async () => {
    await addSkill(agentA, "responder-dm")
    const [s] = await db.query<{ enabled: boolean; version: number; learning_mode: string | null; body: string }>(
      `select enabled, version, learning_mode, body from ai_skills`,
    )
    expect(s).toEqual({ enabled: true, version: 1, learning_mode: null, body: "" })
  })

  it("name is unique per agent, but two agents can have the same name", async () => {
    await addSkill(agentA, "responder-dm")
    await addSkill(agentB, "responder-dm")
    await expect(addSkill(agentA, "responder-dm")).rejects.toThrow()
  })

  it("rejects a bad name, a too long name or description, and an invalid learning mode", async () => {
    await expect(addSkill(agentA, "Responder DM")).rejects.toThrow()
    await expect(addSkill(agentA, "a".repeat(65))).rejects.toThrow()
    await expect(db.query(`insert into ai_skills (agent_id, name, description) values ($1,'ok',$2)`, [agentA, "d".repeat(1025)])).rejects.toThrow()
    await expect(addSkill(agentA, "ok", "learning_mode='x'")).rejects.toThrow()
    await addSkill(agentA, "ok2", "learning_mode='auto'")
  })

  it("a lesson can belong to a skill; deleting the skill keeps the lesson, deleting the agent removes all", async () => {
    const [s] = await addSkill(agentA, "voz-do-negocio")
    await db.query(`insert into ai_lessons (user_id, agent_id, kind, answer, skill_id) values ($1,$2,'rule','Sem gírias',$3)`, [userId, agentA, s.id])
    await db.query(`insert into ai_lessons (user_id, agent_id, kind, answer) values ($1,$2,'rule','Solta')`, [userId, agentA])
    const bySkill = await db.query(`select 1 from ai_lessons where skill_id = $1`, [s.id])
    expect(bySkill).toHaveLength(1)
    await db.query(`delete from ai_skills where id = $1`, [s.id])
    const left = await db.query<{ skill_id: string | null }>(`select skill_id from ai_lessons order by answer`)
    expect(left).toEqual([{ skill_id: null }, { skill_id: null }])
    await addSkill(agentA, "x-y")
    await db.query(`delete from ai_agents where id = $1`, [agentA])
    expect(await db.query(`select 1 from ai_skills where agent_id = $1`, [agentA])).toHaveLength(0)
  })

  it("is additive: existing lessons stay loose (skill_id null)", async () => {
    await db.query(`insert into ai_lessons (user_id, agent_id, kind, answer) values ($1,$2,'rule','Antiga')`, [userId, agentA])
    const [l] = await db.query<{ skill_id: string | null }>(`select skill_id from ai_lessons`)
    expect(l.skill_id).toBeNull()
  })
})
