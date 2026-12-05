import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { handleCoordinator, RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"

const KEY = randomBytes(32).toString("base64")
const SECRET = "coord-secret-flow"

describe("coordinator API: automation flow (conditions)", () => {
  let db: Db
  let userId: string
  let accId: string
  let deps: CoordinatorDeps

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: SECRET, ai: {} as AiClient, encKey: KEY, version: "t", limiter: new RateLimiter() }
    userId = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`))[0].id
    accId = (
      await db.query<{ id: string }>(
        `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, 'ig-1', 'sares', $2, now() + interval '60 days') returning id`,
        [userId, encrypt("t", KEY)],
      )
    )[0].id
  })

  const call = (method: string, path: string, body?: unknown, auth = `Bearer ${SECRET}`) =>
    handleCoordinator(deps, { method, path: path.split("/").filter(Boolean), query: new URLSearchParams(), body, authorization: auth })
  const b = (r: { body: unknown }) => r.body as Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  const code = (r: { body: unknown }) => b(r).error?.code
  const create = async () => {
    const r = await call("POST", "/automations", {
      accountId: accId,
      name: "Guia",
      scope: "any",
      keywords: ["guia"],
      firstDm: { text: "Oi", button: "Quero" },
      askFollow: { on: false, text: "", button: "", maxAsks: 3 },
      linkDm: { text: "Aqui", links: [{ title: "Abrir", url: "https://example.com" }] },
    })
    expect(r.status).toBe(201)
    return b(r).automation.id as string
  }
  const graph = (over: Record<string, unknown> = {}) => ({
    start: "open",
    nodes: [
      { id: "open", type: "send_message", private_reply: true, text: "Oi", buttons: [{ id: "yes", type: "postback", title: "Quero", next: "c" }] },
      { id: "c", type: "condition", condition: { kind: "has_tag", tag: "cliente" }, yes: "vip", no: "link" },
      { id: "vip", type: "send_message", text: "Que bom ver você de novo" },
      { id: "link", type: "send_message", text: "Aqui", buttons: [{ id: "l0", type: "url", title: "Abrir", url: "https://example.com" }] },
    ],
    ...over,
  })

  it("reads the graph the form would build, with nothing blocking", async () => {
    const id = await create()
    const r = await call("GET", `/automations/${id}/flow`)
    expect(r.status).toBe(200)
    expect(b(r)).toMatchObject({ mode: "form", hasDraft: false, status: "draft" })
    expect(b(r).graph.nodes[0].id).toBe("open")
  })

  it("saves a draft with a condition, without touching what is live or turning it on", async () => {
    const id = await create()
    const r = await call("POST", `/automations/${id}/flow`, { graph: graph() })
    expect(r.status).toBe(200)
    expect(b(r)).toMatchObject({ mode: "visual", hasDraft: true, canActivate: true })
    const [a] = await db.query<{ status: string; live: string | null }>(`select status, live_version_id live from automations where id = $1`, [id])
    expect(a).toEqual({ status: "draft", live: null })
  })

  it("a half-built draft saves, shows the problems and cannot be activated", async () => {
    const id = await create()
    const g = graph()
    ;(g.nodes[1] as { no: string }).no = "ghost"
    const saved = await call("POST", `/automations/${id}/flow`, { graph: g })
    expect(b(saved).canActivate).toBe(false)
    expect(b(saved).issues.some((i: { code: string }) => i.code === "missing_target")).toBe(true)
    const r = await call("POST", `/automations/${id}/flow/activate`, { confirmedByOwner: true })
    expect(r.status).toBe(422)
    expect(code(r)).toBe("incomplete")
  })

  it("activating needs the owner's yes, then goes live with a new version", async () => {
    const id = await create()
    await call("POST", `/automations/${id}/flow`, { graph: graph() })
    const no = await call("POST", `/automations/${id}/flow/activate`, {})
    expect(no.status).toBe(422)
    expect(code(no)).toBe("owner_confirmation_required")
    const ok = await call("POST", `/automations/${id}/flow/activate`, { confirmedByOwner: true })
    expect(ok.status).toBe(200)
    expect(b(ok)).toMatchObject({ status: "live", hasDraft: false })
    const [v] = await db.query<{ graph: { nodes: { type: string }[] } }>(
      `select v.graph from automation_versions v join automations a on a.live_version_id = v.id where a.id = $1`,
      [id],
    )
    expect(v.graph.nodes.some((n) => n.type === "condition")).toBe(true)
  })

  it("the old activate route also activates a visual flow", async () => {
    const id = await create()
    await call("POST", `/automations/${id}/flow`, { graph: graph() })
    const r = await call("POST", `/automations/${id}/activate`, { confirmedByOwner: true })
    expect(r.status).toBe(200)
    expect(b(r).status).toBe("live")
  })

  it("a read key can read the flow but not save or activate", async () => {
    const id = await create()
    const key = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!key.ok) throw new Error("key")
    const auth = `Bearer ${key.value}`
    expect((await call("GET", `/automations/${id}/flow`, undefined, auth)).status).toBe(200)
    expect((await call("POST", `/automations/${id}/flow`, { graph: graph() }, auth)).status).toBe(403)
    expect((await call("POST", `/automations/${id}/flow/activate`, { confirmedByOwner: true }, auth)).status).toBe(403)
  })

  it("refuses unknown fields, broken graphs and forbidden promises", async () => {
    const id = await create()
    expect((await call("POST", `/automations/${id}/flow`, { graph: graph(), extra: 1 })).status).toBe(422)
    expect((await call("POST", `/automations/${id}/flow`, { graph: { start: "x", nodes: [{ id: "x", type: "rm" }] } })).status).toBe(422)
    const g = graph()
    ;(g.nodes[2] as { text: string }).text = "Garantimos 100% de resultado, cura garantida"
    const r = await call("POST", `/automations/${id}/flow`, { graph: g })
    expect(r.status).toBe(422)
    expect(code(r)).toBe("forbidden_content")
  })

  it("the form API cannot overwrite a visual flow", async () => {
    const id = await create()
    await call("POST", `/automations/${id}/flow`, { graph: graph() })
    const r = await call("PATCH", `/automations/${id}`, { name: "Outro nome" })
    expect(r.status).toBe(422)
  })
  it("reads where people stop: counts per step and who is stuck, with a read key", async () => {
    const id = await create()
    const [v] = await db.query<{ id: string }>(
      `insert into automation_versions (automation_id, version, graph) values ($1, 1, '{"nodes":[],"start":"open"}') returning id`,
      [id],
    )
    for (const [n, node, hoursAgo] of [
      [1, "ask", 30],
      [2, "ask", 1],
      [3, "open", 40],
    ] as const) {
      const [c] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, $2, $3) returning id`, [
        accId,
        `ig${n}`,
        `u${n}`,
      ])
      const [r] = await db.query<{ id: string }>(
        `insert into flow_runs (contact_id, automation_id, version_id, current_node, status, waiting_for) values ($1, $2, $3, $4, 'waiting', 'input') returning id`,
        [c.id, id, v.id, node],
      )
      await db.query(
        `insert into flow_run_steps (run_id, automation_id, version_id, node_id, entered_at) values ($1, $2, $3, $4, now() - make_interval(hours => $5))`,
        [r.id, id, v.id, node, hoursAgo],
      )
    }
    const key = await createKey(db, userId, { name: "leitura", scope: "read" })
    if (!key.ok) throw new Error("key")
    const auth = `Bearer ${key.value}`
    const steps = await call("GET", `/automations/${id}/steps`, undefined, auth)
    expect(steps.status).toBe(200)
    const ask = b(steps).steps.find((x: { nodeId: string }) => x.nodeId === "ask")
    expect(ask).toMatchObject({ reached: 2, stuck: 1, waiting: 1 })
    const stuck = await call("GET", `/automations/${id}/steps/stuck`, undefined, auth)
    expect(b(stuck).people.map((p: { username: string }) => p.username)).toEqual(["u3", "u1"])
    expect((await call("GET", `/automations/00000000-0000-0000-0000-000000000000/steps`)).status).toBe(404)
  })
})
