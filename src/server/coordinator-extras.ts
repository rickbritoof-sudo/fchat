// Coordinator API: three small things the panel has and the API lacked.
//
//   POST   /automations/{id}/duplicate   { name? }                    a new DRAFT copy (form automations)
//   DELETE /automations/{id}             { confirmedByOwner }         deletes it (stops it if live)
//   POST   /agents/{id}/knowledge/draft  { url?, useInstagram? }     a DRAFT of the knowledge base; saves nothing
//
// Duplicating always makes a draft in the same account: going live is the usual activate with the
// owner's yes. Deleting needs { confirmedByOwner: true }. The knowledge draft only reads the
// clinic's own site and connected Instagram and returns text; to save it the Coordinator uses
// PATCH /agents/{id} { knowledge }, which has its own rules. All audited.

import type { Db } from "./db"
import { audit, fail, needsOwner, object, type Actor, type Res } from "./coordinator-agents"
import { deleteAutomation, loadWizard, saveAutomation } from "./automations"
import { draftKnowledge, ImportError, readInstagram, readWebsite } from "./ai/import"
import { getAiKeys, getAiSettings, getApiKey } from "./ai/settings"
import { ownAgent } from "./ai/agents"
import { env } from "./env"
import { AiError, isEmptyAnswer, isPrivacyBlock, type AiClient } from "./ai/openrouter"

const UUID = /^[0-9a-f-]{36}$/i

async function automationRow(db: Db, userId: string, id: string) {
  if (!UUID.test(id)) return null
  const [r] = await db.query<{ id: string; name: string; status: string }>(
    `select a.id, a.name, a.status from automations a join ig_accounts acc on acc.id = a.ig_account_id where a.id = $1 and acc.user_id = $2`,
    [id, userId],
  )
  return r ?? null
}

export async function duplicateAutomationApi(db: Db, a: Actor, id: string, raw: unknown): Promise<Res> {
  const row = await automationRow(db, a.userId, id)
  if (!row) return fail(404, "not_found", "automation not found")
  const b = raw === undefined || raw === null ? {} : object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  for (const k of Object.keys(b)) if (k !== "name") return fail(422, "validation", `unknown field ${k}; allowed: name`)
  if (b.name !== undefined && (typeof b.name !== "string" || !b.name.trim() || b.name.length > 80)) return fail(422, "validation", "name must be text up to 80 characters")
  const cur = await loadWizard(db, a.userId, id)
  if (!cur) return fail(404, "not_found", "automation not found")
  if (cur.kind === "flow") return fail(422, "unsupported", "automations drawn in the visual editor are not copied by the API yet; duplicate it in the panel")
  const name = typeof b.name === "string" ? b.name.trim() : `${row.name} (cópia)`.slice(0, 80)
  const r = await saveAutomation(db, a.userId, null, { ...cur.wizard, name }, false, "pt")
  if (!r.ok) return fail(422, "validation", "the copy is not valid: " + JSON.stringify(r.issues).slice(0, 300))
  await audit(db, a, { action: "automation.duplicate", targetType: "automation", targetId: r.id, before: { from: id }, after: { name, status: "draft" } })
  return { status: 201, body: { ok: true, id: r.id, name, status: "draft", from: id } }
}

export async function deleteAutomationApi(db: Db, a: Actor, id: string, raw: unknown): Promise<Res> {
  const row = await automationRow(db, a.userId, id)
  if (!row) return fail(404, "not_found", "automation not found")
  const b = object(raw)
  if (!b) return needsOwner(["deleting an automation"])
  for (const k of Object.keys(b)) if (k !== "confirmedByOwner") return fail(422, "validation", `unknown field ${k}; allowed: confirmedByOwner`)
  if (b.confirmedByOwner !== true) return needsOwner(["deleting an automation"])
  await deleteAutomation(db, a.userId, id)
  await audit(db, a, { action: "automation.delete", targetType: "automation", targetId: id, before: { name: row.name, status: row.status }, confirmed: true })
  return { status: 200, body: { ok: true } }
}

export async function knowledgeDraftApi(deps: { db: Db; ai: AiClient; encKey: string }, a: Actor, agentId: string, raw: unknown): Promise<Res> {
  const { db } = deps
  const agent = await ownAgent(db, a.userId, agentId)
  if (!agent) return fail(404, "not_found", "agent not found")
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  for (const k of Object.keys(b)) if (k !== "url" && k !== "useInstagram") return fail(422, "validation", `unknown field ${k}; allowed: url, useInstagram`)
  if (b.url !== undefined && typeof b.url !== "string") return fail(422, "validation", "url must be text")
  if (b.useInstagram !== undefined && typeof b.useInstagram !== "boolean") return fail(422, "validation", "useInstagram must be true or false")
  const url = ((b.url as string | undefined) ?? "").trim().slice(0, 300)
  const useInstagram = b.useInstagram === true
  if (!url && !useInstagram) return fail(422, "validation", "send a url, useInstagram: true, or both")
  const apiKey = await getApiKey(db, a.userId, deps.encKey)
  if (!apiKey) return fail(409, "no_ai_key", "the AI key is not set (the owner sets it in Atendente IA)")
  const s = await getAiSettings(db, a.userId, agent)
  const parts: string[] = []
  const used: string[] = []
  try {
    if (url) {
      parts.push(await readWebsite(url))
      used.push("site")
    }
    if (useInstagram) {
      parts.push(await readInstagram(db, a.userId, deps.encKey, { apiVersion: env.apiVersion(), agentId: agent }))
      used.push("instagram")
    }
    const draft = await draftKnowledge(
      { db, ai: deps.ai },
      { userId: a.userId, agentId: agent, apiKey, keys: await getAiKeys(db, a.userId, deps.encKey), models: [s.model, s.fallbackModel].filter(Boolean), privacy: s.privacyStrict, businessName: s.businessName, sources: parts.join("\n\n") },
    )
    await audit(db, a, { action: "knowledge.draft", targetType: "agent", targetId: agent, after: { sources: used, length: draft.length } })
    return { status: 200, body: { ok: true, agentId: agent, draft, sources: used, saved: false } }
  } catch (e) {
    if (e instanceof ImportError) {
      const status = e.code === "bad_url" ? 422 : 502
      return fail(status, e.code, `could not read the source (${e.code})`)
    }
    if (isPrivacyBlock(e)) return fail(409, "privacy_block", "the AI provider refused it under the strict privacy setting")
    if (isEmptyAnswer(e)) return fail(502, "empty_answer", "the AI returned nothing; try again")
    return fail(502, "ai_error", (e instanceof AiError ? e.message : String(e)).slice(0, 200))
  }
}
