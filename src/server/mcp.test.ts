import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { RateLimiter, type CoordinatorDeps } from "./coordinator"
import type { AiClient } from "./ai/openrouter"
import { createKey } from "./coordinator-keys"
import { handleMcp, MCP_TOOLS } from "./mcp"

describe("MCP connector over the Coordinator API", () => {
  let db: Db
  let deps: CoordinatorDeps
  let readKey: string
  const rpc = (auth: string | null, method: string, params?: unknown, id: number | undefined = 1) =>
    handleMcp(deps, auth, { jsonrpc: "2.0", id, method, params }, "t")
  const result = (r: { body: unknown }) => (r.body as { result: Record<string, unknown> }).result

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    deps = { db, secret: undefined, ai: {} as AiClient, encKey: "k", version: "t", limiter: new RateLimiter() }
    const [{ id: userId }] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@x.com', 'x') returning id`)
    const k = await createKey(db, userId, { name: "Claude", scope: "read" })
    if (!k.ok) throw new Error(k.error)
    readKey = `Bearer ${k.value}`
  })

  it("answers nothing without a valid key, initialize included", async () => {
    expect((await rpc(null, "initialize", { protocolVersion: "2025-06-18" })).status).toBe(401)
    expect((await rpc("Bearer nope", "tools/list")).status).toBe(401)
    expect((await rpc("Bearer nope", "tools/call", { name: "plugchat_health", arguments: {} })).status).toBe(401)
  })

  it("initializes, lists the tools and answers notifications with 202", async () => {
    const init = await rpc(readKey, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "x", version: "1" } })
    expect(result(init)).toMatchObject({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "plugchat" } })
    expect(result(await rpc(readKey, "initialize", { protocolVersion: "1999-01-01" })).protocolVersion).toBe("2025-11-25")
    expect(await handleMcp(deps, readKey, { jsonrpc: "2.0", method: "notifications/initialized" }, "t")).toEqual({ status: 202, body: null })
    const tools = result(await rpc(readKey, "tools/list")).tools as { name: string; annotations: { readOnlyHint: boolean } }[]
    expect(tools.map((t) => t.name)).toEqual(MCP_TOOLS.map((t) => t.name))
    expect(tools.find((t) => t.name === "plugchat_api_write")?.annotations.readOnlyHint).toBe(false)
  })

  it("calls go through the Coordinator API with the same key and its limits", async () => {
    const h = result(await rpc(readKey, "tools/call", { name: "plugchat_health", arguments: {} }))
    expect(h.isError).toBe(false)
    expect(JSON.parse((h.content as { text: string }[])[0].text)).toMatchObject({ ok: true })
    const acc = result(await rpc(readKey, "tools/call", { name: "plugchat_api_get", arguments: { path: "accounts" } }))
    expect(acc.isError).toBe(false)
    // a read key cannot change anything through MCP either
    const w = result(await rpc(readKey, "tools/call", { name: "plugchat_api_write", arguments: { method: "POST", path: "lessons", body: { text: "x" } } }))
    expect(w.isError).toBe(true)
    expect(w.structuredContent).toMatchObject({ ok: false, error: { code: "read_only_key" } })
  })

  it("refuses odd paths, unknown tools and methods", async () => {
    const bad = result(await rpc(readKey, "tools/call", { name: "plugchat_api_get", arguments: { path: "../../etc" } }))
    expect(bad).toMatchObject({ isError: true })
    expect((await rpc(readKey, "tools/call", { name: "nope" })).body).toMatchObject({ error: { code: -32602 } })
    expect((await rpc(readKey, "resources/list")).body).toMatchObject({ error: { code: -32601 } })
    expect((await handleMcp(deps, readKey, { id: 1, method: "x" }, "t")).status).toBe(400)
  })
})

describe("named tools for the newer Coordinator endpoints", () => {
  const tool = (n: string) => MCP_TOOLS.find((t) => t.name === n)!
  it("maps each one to its API request, with the id in the path and the rest in the body", () => {
    expect(tool("plugchat_inbox_state").request({ contactId: "c1", status: "closed" })).toEqual({ method: "POST", path: "inbox/c1/state", body: { status: "closed" } })
    expect(tool("plugchat_contact_field").request({ contactId: "c1", key: "k", value: "v", confirmedByOwner: true }).path).toBe("contacts/c1/field")
    expect(tool("plugchat_funnel_stage").request({ method: "DELETE", stageId: "s1", confirmedByOwner: true })).toEqual({ method: "DELETE", path: "crm/stages", body: { stageId: "s1", confirmedByOwner: true } })
    expect(tool("plugchat_catalog_change").request({ kind: "tags", method: "PATCH", body: { name: "a" } })).toEqual({ method: "PATCH", path: "catalog/tags", body: { name: "a" } })
    expect(tool("plugchat_automation_delete").request({ automationId: "a1", confirmedByOwner: true })).toEqual({ method: "DELETE", path: "automations/a1", body: { confirmedByOwner: true } })
    expect(tool("plugchat_report_weekly").request({ date: "2026-12-05" }).path).toBe("report/weekly")
    expect(["plugchat_inbox_state", "plugchat_knowledge_draft", "plugchat_card_value"].every((n) => !tool(n).readOnly)).toBe(true)
    expect(["plugchat_catalog", "plugchat_report_monthly"].every((n) => tool(n).readOnly)).toBe(true)
  })
})
