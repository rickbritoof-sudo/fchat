// MCP connector over the Coordinator API (Streamable HTTP, JSON responses, no sessions).
// An assistant that speaks MCP (Claude, Muse...) gets the Coordinator API as tools. Every tool
// call goes through handleCoordinator with the same key: the same scopes (a read key only
// reads), the same owner rules (confirmedByOwner, caps, autonomy) and the same log. Nothing
// here can do more than the REST API.

import { handleCoordinator, type CoordinatorDeps } from "./coordinator"

export const MCP_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"]

type Json = Record<string, unknown>
type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Json }
type Tool = {
  name: string
  description: string
  inputSchema: Json
  /** turns the tool's arguments into one Coordinator API request */
  request: (a: Json) => { method: string; path: string; query?: Record<string, unknown>; body?: unknown }
  readOnly: boolean
}

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v))
/** one path segment: ids only, never "../" */
const seg = (v: unknown) => encodeURIComponent(str(v))
const obj = (props: Json, required: string[] = []): Json => ({ type: "object", properties: props, required, additionalProperties: false })
const S = (description: string): Json => ({ type: "string", description })
const accountId = S("connected account id (see plugchat_accounts); required when the owner has 2+ accounts in CRM reads")
const adAccountId = S("ad account id, like act_123 (see plugchat_ads_accounts)")

export const MCP_TOOLS: Tool[] = [
  {
    name: "plugchat_health",
    description: "Checks the installation and the key: version, database, which scope the key has.",
    inputSchema: obj({}),
    request: () => ({ method: "GET", path: "health" }),
    readOnly: true,
  },
  {
    name: "plugchat_accounts",
    description: "Connected Instagram/Facebook accounts and the AI agent linked to each one.",
    inputSchema: obj({}),
    request: () => ({ method: "GET", path: "accounts" }),
    readOnly: true,
  },
  {
    name: "plugchat_report_daily",
    description: "The owner's report for a period, per connected account: conversations, leads, handoffs, AI spend.",
    inputSchema: obj({ accountId, date: S("YYYY-MM-DD, default today (São Paulo)") }),
    request: (a) => ({ method: "GET", path: "report/daily", query: { accountId: a.accountId, date: a.date } }),
    readOnly: true,
  },
  {
    name: "plugchat_inbox",
    description: "Conversations in the inbox. folder=handoff lists the ones waiting for a person.",
    inputSchema: obj({
      folder: { type: "string", enum: ["all", "reminders", "starred", "handoff"] },
      status: { type: "string", enum: ["open", "closed"] },
      q: S("search text"),
    }),
    request: (a) => ({ method: "GET", path: "inbox", query: { folder: a.folder, status: a.status, q: a.q } }),
    readOnly: true,
  },
  {
    name: "plugchat_contacts",
    description: "Contacts (CRM) of one connected account, with origin, stage and tags. Filter by text, origin or stage.",
    inputSchema: obj({ accountId, q: S("name, @username, phone or e-mail"), source: S("origin channel, e.g. comment, dm, story"), stageId: S("funnel stage id"), limit: { type: "integer", minimum: 1, maximum: 200 } }),
    request: (a) => ({ method: "GET", path: "contacts", query: { accountId: a.accountId, q: a.q, source: a.source, stageId: a.stageId, limit: a.limit } }),
    readOnly: true,
  },
  {
    name: "plugchat_contact_timeline",
    description: "Everything that happened with one contact: messages, AI replies, stage moves, notes.",
    inputSchema: obj({ contactId: S("contact id"), limit: { type: "integer", minimum: 1, maximum: 200 } }, ["contactId"]),
    request: (a) => ({ method: "GET", path: `contacts/${seg(a.contactId)}/timeline`, query: { limit: a.limit } }),
    readOnly: true,
  },
  {
    name: "plugchat_crm_pipeline",
    description: "The funnel of one connected account: stages and the cards in each.",
    inputSchema: obj({ accountId }),
    request: (a) => ({ method: "GET", path: "crm/pipeline", query: { accountId: a.accountId } }),
    readOnly: true,
  },
  {
    name: "plugchat_activity",
    description: "What happened recently in one account (new leads, replies, handoffs, comment queue).",
    inputSchema: obj({ accountId, since: S("ISO date"), limit: { type: "integer", minimum: 1, maximum: 200 } }),
    request: (a) => ({ method: "GET", path: "activity", query: { accountId: a.accountId, since: a.since, limit: a.limit } }),
    readOnly: true,
  },
  {
    name: "plugchat_ads_accounts",
    description: "Meta ad accounts the owner connected, and the connected account each is linked to.",
    inputSchema: obj({ accountId }),
    request: (a) => ({ method: "GET", path: "ads/accounts", query: { accountId: a.accountId } }),
    readOnly: true,
  },
  {
    name: "plugchat_ads_report",
    description: "Ads report read live from Meta: campaigns, ad sets or ads with spend, leads, cost per lead, conversations, cost per conversation.",
    inputSchema: obj(
      {
        adAccountId,
        period: { type: "string", enum: ["today", "last_7d", "last_30d"] },
        level: { type: "string", enum: ["campaign", "adset", "ad"] },
        campaignId: S("only the ad sets/ads of this campaign"),
        adsetId: S("only the ads of this ad set"),
        accountId,
      },
      ["adAccountId"],
    ),
    request: (a) => ({ method: "GET", path: "ads/report", query: { adAccountId: a.adAccountId, period: a.period, level: a.level, campaignId: a.campaignId, adsetId: a.adsetId, accountId: a.accountId } }),
    readOnly: true,
  },
  {
    name: "plugchat_ads_policy",
    description: "What the owner allows in an ad account: autonomy level and daily/monthly caps. Only the owner changes it.",
    inputSchema: obj({ adAccountId }, ["adAccountId"]),
    request: (a) => ({ method: "GET", path: "ads/policy", query: { adAccountId: a.adAccountId } }),
    readOnly: true,
  },
  {
    name: "plugchat_report_weekly",
    description: "The owner's report for the 7 days ending on a date, per connected account, with the change in percent against the week before.",
    inputSchema: obj({ accountId, date: S("YYYY-MM-DD, last day of the week; default today (São Paulo)") }),
    request: (a) => ({ method: "GET", path: "report/weekly", query: { accountId: a.accountId, date: a.date } }),
    readOnly: true,
  },
  {
    name: "plugchat_report_monthly",
    description: "The owner's report for a calendar month, per connected account, with the change in percent against the month before.",
    inputSchema: obj({ accountId, month: S("YYYY-MM; default this month until today") }),
    request: (a) => ({ method: "GET", path: "report/monthly", query: { accountId: a.accountId, month: a.month } }),
    readOnly: true,
  },
  {
    name: "plugchat_catalog",
    description: "The contacts' catalog: tags (with colors and counts), custom fields (key, type, options) and saved segments. Field keys come from here.",
    inputSchema: obj({}),
    request: () => ({ method: "GET", path: "catalog" }),
    readOnly: true,
  },
  {
    name: "plugchat_inbox_state",
    description: "Changes a conversation like the inbox buttons: mark read, close or reopen, star, reminder, or hand it to the team (human) or back to the AI (auto, needs confirmedByOwner).",
    inputSchema: obj(
      {
        contactId: S("contact id"),
        read: { type: "boolean", enum: [true] },
        status: { type: "string", enum: ["open", "closed"] },
        starred: { type: "boolean" },
        remindInHours: { type: ["integer", "null"], minimum: 1, maximum: 720 },
        aiMode: { type: "string", enum: ["auto", "human"] },
        confirmedByOwner: { type: "boolean", description: "only true after the owner said yes (required to give a conversation back to the AI)" },
      },
      ["contactId"],
    ),
    request: ({ contactId, ...body }) => ({ method: "POST", path: `inbox/${seg(contactId)}/state`, body }),
    readOnly: false,
  },
  {
    name: "plugchat_contact_field",
    description: "Sets (or clears, with an empty value) a custom field of a contact. Needs confirmedByOwner: true after the owner's yes.",
    inputSchema: obj({ contactId: S("contact id"), key: S("field key from plugchat_catalog"), value: S("new value; empty clears it"), confirmedByOwner: { type: "boolean" } }, ["contactId", "key", "value"]),
    request: ({ contactId, ...body }) => ({ method: "POST", path: `contacts/${seg(contactId)}/field`, body }),
    readOnly: false,
  },
  {
    name: "plugchat_card_value",
    description: "Sets or clears (value null) the value in reais of a contact's funnel card, and optionally its title. Needs confirmedByOwner: true after the owner's yes.",
    inputSchema: obj({ contactId: S("contact id"), value: { type: ["number", "null"] }, title: S("card title, up to 80 characters"), confirmedByOwner: { type: "boolean" } }, ["contactId", "value"]),
    request: ({ contactId, ...body }) => ({ method: "POST", path: `contacts/${seg(contactId)}/value`, body }),
    readOnly: false,
  },
  {
    name: "plugchat_funnel_stage",
    description:
      "Funnel stages of one account: POST adds a stage (pipelineId, name); PATCH renames (name), sets humanOnly or moves it (move -1 or 1); DELETE removes an empty stage. Rename, humanOnly and delete need confirmedByOwner: true.",
    inputSchema: obj(
      {
        method: { type: "string", enum: ["POST", "PATCH", "DELETE"] },
        pipelineId: S("funnel id from plugchat_crm_pipeline (POST)"),
        stageId: S("stage id (PATCH, DELETE)"),
        name: S("stage name, up to 40 characters"),
        humanOnly: { type: "boolean" },
        move: { type: "integer", enum: [-1, 1] },
        confirmedByOwner: { type: "boolean" },
      },
      ["method"],
    ),
    request: ({ method, ...body }) => ({ method: str(method), path: "crm/stages", body }),
    readOnly: false,
  },
  {
    name: "plugchat_catalog_change",
    description:
      "Changes the catalog: kind tags, fields or segments with method POST (create), PATCH (tags: rename/color; fields: rename) or DELETE. Create is free; rename, color and delete need confirmedByOwner: true. The item goes in the body (name / key / id).",
    inputSchema: obj(
      {
        kind: { type: "string", enum: ["tags", "fields", "segments"] },
        method: { type: "string", enum: ["POST", "PATCH", "DELETE"] },
        body: { type: "object", description: "tags: { name, rename?, color?, confirmedByOwner }; fields: { label, type?, options? } or { key, label, confirmedByOwner } or { key, confirmedByOwner }; segments: { name, filter } or { id, confirmedByOwner }" },
      },
      ["kind", "method"],
    ),
    request: (a) => ({ method: str(a.method), path: `catalog/${seg(a.kind)}`, body: a.body ?? {} }),
    readOnly: false,
  },
  {
    name: "plugchat_automation_duplicate",
    description: "Copies a comment-to-DM automation as a new DRAFT in the same account. Going live is the usual activate, with the owner's yes.",
    inputSchema: obj({ automationId: S("automation id"), name: S("name of the copy; default 'name (cópia)'") }, ["automationId"]),
    request: ({ automationId, ...body }) => ({ method: "POST", path: `automations/${seg(automationId)}/duplicate`, body }),
    readOnly: false,
  },
  {
    name: "plugchat_automation_delete",
    description: "Deletes an automation (stops it if live). Needs confirmedByOwner: true after the owner's yes.",
    inputSchema: obj({ automationId: S("automation id"), confirmedByOwner: { type: "boolean" } }, ["automationId"]),
    request: ({ automationId, ...body }) => ({ method: "DELETE", path: `automations/${seg(automationId)}`, body }),
    readOnly: false,
  },
  {
    name: "plugchat_knowledge_draft",
    description: "Reads the clinic's site and/or connected Instagram and returns a DRAFT of the agent's knowledge base. Saves nothing and uses a little of the AI budget; to save it, PATCH the agent's knowledge with plugchat_api_write.",
    inputSchema: obj({ agentId: S("agent id"), url: S("the clinic's site"), useInstagram: { type: "boolean" } }, ["agentId"]),
    request: ({ agentId, ...body }) => ({ method: "POST", path: `agents/${seg(agentId)}/knowledge/draft`, body }),
    readOnly: false,
  },
  {
    name: "plugchat_api_get",
    description:
      "Any read (GET) of the Plugchat Coordinator API v1 not covered by another tool, e.g. agents, agents/{id}/lessons, automations, posts, ads/actions. See API_COORDENADOR.md for the list.",
    inputSchema: obj({ path: S("path after /api/coordinator/v1, e.g. agents or automations/{id}"), query: { type: "object", additionalProperties: { type: ["string", "number", "boolean"] } } }, ["path"]),
    request: (a) => ({ method: "GET", path: str(a.path), query: (a.query as Json) ?? {} }),
    readOnly: true,
  },
  {
    name: "plugchat_api_write",
    description:
      "A change through the Coordinator API v1 (needs a read and write key). The same rules as the REST API apply: what needs the owner's yes asks for confirmedByOwner, drafts stay drafts, ads are created paused and spending waits for the owner's approval and caps. See API_COORDENADOR.md.",
    inputSchema: obj(
      {
        method: { type: "string", enum: ["POST", "PATCH", "DELETE"] },
        path: S("path after /api/coordinator/v1, e.g. lessons or ads/campaigns/{id}/status"),
        body: { type: "object" },
      },
      ["method", "path"],
    ),
    request: (a) => ({ method: str(a.method), path: str(a.path), body: a.body ?? {} }),
    readOnly: false,
  },
]

const rpcResult = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id: id ?? null, result })
const rpcError = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } })

/** A path the tools may reach: plain segments only. */
function cleanPath(p: string): string[] | null {
  const parts = p.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean)
  if (!parts.length || parts.some((x) => x === "." || x === ".." || !/^[\w.%-]{1,80}$/.test(x))) return null
  return parts.map((x) => decodeURIComponent(x))
}

/**
 * One JSON-RPC message in, one out (null for a notification). `authorization` is the request's
 * Authorization header, passed as is to the Coordinator API: no key, no tools.
 */
export async function handleMcp(deps: CoordinatorDeps, authorization: string | null, msg: unknown, version: string): Promise<{ status: number; body: unknown | null }> {
  const m = (msg && typeof msg === "object" && !Array.isArray(msg) ? msg : {}) as Rpc
  if (m.jsonrpc !== "2.0" || typeof m.method !== "string") return { status: 400, body: rpcError(m.id, -32600, "invalid request") }
  const isNotification = m.id === undefined
  if (isNotification) return { status: 202, body: null }

  const noKey = { status: 401, body: rpcError(m.id, -32001, "a Plugchat Coordinator key is required (Authorization: Bearer ...)") }
  // the key is checked on every message, initialize included: an unknown caller learns nothing.
  // A tool call is checked by the call itself (one request, one rate-limit hit).
  if (m.method !== "tools/call") {
    const health = await handleCoordinator(deps, { method: "GET", path: ["health"], query: new URLSearchParams(), body: undefined, authorization })
    if (health.status === 401 || health.status === 503) return noKey
  }

  switch (m.method) {
    case "initialize": {
      const asked = str(m.params?.protocolVersion)
      return {
        status: 200,
        body: rpcResult(m.id, {
          protocolVersion: MCP_PROTOCOL_VERSIONS.includes(asked) ? asked : MCP_PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "plugchat", title: "Plugchat", version },
          instructions:
            "Plugchat (Instagram/Facebook automation, AI agents, CRM and Meta Ads) for one owner. Accounts never mix: pass accountId. Changes follow the owner's rules: some need confirmedByOwner (only after the owner said yes), ads are created paused, spending waits for the owner's approval and never passes the caps.",
        }),
      }
    }
    case "ping":
      return { status: 200, body: rpcResult(m.id, {}) }
    case "tools/list":
      return {
        status: 200,
        body: rpcResult(m.id, {
          tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: t.readOnly, openWorldHint: false } })),
        }),
      }
    case "tools/call": {
      const tool = MCP_TOOLS.find((t) => t.name === m.params?.name)
      if (!tool) return { status: 200, body: rpcError(m.id, -32602, "unknown tool") }
      const args = (m.params?.arguments && typeof m.params.arguments === "object" ? m.params.arguments : {}) as Json
      const r = tool.request(args)
      const path = cleanPath(r.path)
      if (!path) return { status: 200, body: rpcResult(m.id, { content: [{ type: "text", text: "invalid path" }], isError: true }) }
      if (!["GET", "POST", "PATCH", "DELETE"].includes(r.method)) return { status: 200, body: rpcResult(m.id, { content: [{ type: "text", text: "invalid method" }], isError: true }) }
      const query = new URLSearchParams()
      for (const [k, v] of Object.entries(r.query ?? {})) if (v !== undefined && v !== null && v !== "") query.set(k, str(v))
      const res = await handleCoordinator(deps, { method: r.method, path, query, body: r.method === "GET" ? undefined : r.body, authorization })
      if (res.status === 401 || (res.status === 503 && (res.body as { error?: { code?: string } })?.error?.code === "coordinator_not_configured")) return noKey
      return {
        status: 200,
        body: rpcResult(m.id, {
          content: [{ type: "text", text: JSON.stringify(res.body) }],
          structuredContent: res.body && typeof res.body === "object" && !Array.isArray(res.body) ? res.body : { value: res.body },
          isError: res.status >= 400,
        }),
      }
    }
    default:
      return { status: 200, body: rpcError(m.id, -32601, "method not found") }
  }
}
