import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { flowSteps, stuckPeople } from "./flow-steps"

let db: Db
let userId: string
let autoId: string
let versionId: string
let accId: string

async function person(n: number) {
  const [c] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, $2, $3) returning id`, [
    accId,
    `ig${n}`,
    `u${n}`,
  ])
  return c.id
}
async function run(contactId: string, node: string, status: string, hoursAgo: number, visited: string[]) {
  const [r] = await db.query<{ id: string }>(
    `insert into flow_runs (contact_id, automation_id, version_id, current_node, status, waiting_for, updated_at) values ($1, $2, $3, $4, $5, $6, now()) returning id`,
    [contactId, autoId, versionId, node, status, status === "waiting" ? "input" : null],
  )
  for (const v of visited) {
    await db.query(
      `insert into flow_run_steps (run_id, automation_id, version_id, node_id, entered_at) values ($1, $2, $3, $4, now() - make_interval(hours => $5))`,
      [r.id, autoId, versionId, v, hoursAgo],
    )
  }
}

beforeEach(async () => {
  db = await openDb({ pgliteDir: "memory://", url: "" })
  ;[{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`)
  ;[{ id: accId }] = await db.query<{ id: string }>(
    `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, status, token_expires_at) values ($1, '1', 'sares', 'x', 'ok', now() + interval '30 days') returning id`,
    [userId],
  )
  ;[{ id: autoId }] = await db.query<{ id: string }>(`insert into automations (ig_account_id, name, status) values ($1, 'A', 'live') returning id`, [accId])
  ;[{ id: versionId }] = await db.query<{ id: string }>(
    `insert into automation_versions (automation_id, version, graph) values ($1, 1, '{"nodes":[],"start":"open"}') returning id`,
    [autoId],
  )
})

describe("flowSteps", () => {
  it("counts who reached each step and who stopped", async () => {
    await run(await person(1), "link", "done", 5, ["open", "ask", "link"])
    await run(await person(2), "ask", "waiting", 30, ["open", "ask"])
    await run(await person(3), "ask", "waiting", 1, ["open", "ask"])
    await run(await person(4), "open", "waiting", 48, ["open"])
    const s = (await flowSteps(db, userId, autoId))!
    expect(s.runs).toBe(4)
    expect(s.done).toBe(1)
    const at = (id: string) => s.steps.find((x) => x.nodeId === id)!
    expect(at("open").reached).toBe(4)
    expect(at("ask").reached).toBe(3)
    expect(at("link").reached).toBe(1)
    expect(at("ask")).toMatchObject({ stuck: 1, waiting: 1 })
    expect(at("open")).toMatchObject({ stuck: 1, waiting: 0 })
  })

  it("lists who is stuck, oldest first, and respects the stuck time and the owner", async () => {
    await run(await person(1), "ask", "waiting", 30, ["open", "ask"])
    await run(await person(2), "ask", "waiting", 50, ["open", "ask"])
    await run(await person(3), "ask", "waiting", 1, ["open", "ask"])
    const list = (await stuckPeople(db, userId, autoId))!
    expect(list.map((p) => p.username)).toEqual(["u2", "u1"])
    expect((await stuckPeople(db, userId, autoId, { stuckHours: 40 }))!.map((p) => p.username)).toEqual(["u2"])
    expect(await stuckPeople(db, userId, autoId, { nodeId: "open" })).toEqual([])
    const [other] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('x@y.z', 'x') returning id`)
    expect(await flowSteps(db, other.id, autoId)).toBeNull()
    expect(await stuckPeople(db, other.id, autoId)).toBeNull()
  })
})
