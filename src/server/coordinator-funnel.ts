// Coordinator API: the funnel's stages and a card's value, as the Funnel screen has them.
//
//   POST   /crm/stages   { pipelineId, name }                       adds an open stage (free)
//   PATCH  /crm/stages   { stageId, name?, humanOnly?, move?: -1|1, confirmedByOwner }
//   DELETE /crm/stages   { stageId, confirmedByOwner }               only an empty stage
//   POST   /contacts/{id}/value { value: reais|null, title?, confirmedByOwner }
//
// The pipeline and stage ids come from GET /crm/pipeline. A stage belongs to one account's own
// funnel. Adding a stage and moving it up or down are free; renaming, "só humano" (which keeps the AI
// from moving cards out of it), deleting and changing a person's card value need
// { confirmedByOwner: true }. Everything is audited.

import type { Db } from "./db"
import { audit, fail, isRes, needsOwner, object, type Actor, type Res } from "./coordinator-agents"
import { addStage, contactDeal, deleteStage, ensureDeal, moveStage, setDealValue, updateStage, type StageError } from "./crm"

const UUID = /^[0-9a-f-]{36}$/i

function body(raw: unknown, allowed: string[]): Record<string, unknown> | Res {
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  for (const k of Object.keys(b)) if (!allowed.includes(k)) return fail(422, "validation", `unknown field ${k}; allowed: ${allowed.join(", ")}`)
  return b
}

const accountIds = async (db: Db, userId: string) => (await db.query<{ id: string }>(`select id from ig_accounts where user_id = $1`, [userId])).map((a) => a.id)

function stageFail(e: StageError): Res {
  if (e === "bad_name") return fail(422, "validation", "the stage name needs letters or numbers (up to 40 characters)")
  if (e === "too_many") return fail(422, "limit", "a funnel can have at most 12 stages")
  if (e === "not_empty") return fail(409, "not_empty", "move the cards out of this stage first")
  if (e === "last_open") return fail(409, "last_open", "a funnel needs at least one open stage")
  return fail(404, "not_found", "stage or funnel not found (see GET /crm/pipeline)")
}

async function stageInfo(db: Db, stageId: string) {
  const [s] = await db.query<{ id: string; name: string; human_only: boolean; position: number; kind: string; pipeline_id: string }>(
    `select id, name, human_only, position, kind, pipeline_id from crm_stages where id = $1`,
    [stageId],
  )
  return s ?? null
}

export async function stageApi(db: Db, a: Actor, method: "POST" | "PATCH" | "DELETE", raw: unknown): Promise<Res> {
  const b = body(raw, ["pipelineId", "stageId", "name", "humanOnly", "move", "confirmedByOwner"])
  if (isRes(b)) return b
  const ids = await accountIds(db, a.userId)
  if (method === "POST") {
    if (typeof b.pipelineId !== "string" || !UUID.test(b.pipelineId)) return fail(422, "validation", "pipelineId is required (see GET /crm/pipeline)")
    if (typeof b.name !== "string") return fail(422, "validation", "name is required")
    const e = await addStage(db, ids, b.pipelineId, b.name)
    if (e) return stageFail(e)
    await audit(db, a, { action: "stage.create", targetType: "pipeline", targetId: b.pipelineId, after: { name: b.name.trim() }, confirmed: false })
    return { status: 201, body: { ok: true } }
  }
  if (typeof b.stageId !== "string" || !UUID.test(b.stageId)) return fail(422, "validation", "stageId is required (see GET /crm/pipeline)")
  const before = await stageInfo(db, b.stageId)
  if (!before) return stageFail("not_found")
  if (method === "DELETE") {
    if (b.confirmedByOwner !== true) return needsOwner(["deleting a funnel stage"])
    const e = await deleteStage(db, ids, b.stageId)
    if (e) return stageFail(e)
    await audit(db, a, { action: "stage.delete", targetType: "stage", targetId: before.id, before: { name: before.name }, confirmed: true })
    return { status: 200, body: { ok: true } }
  }
  if (b.name !== undefined && typeof b.name !== "string") return fail(422, "validation", "name must be text")
  if (b.humanOnly !== undefined && typeof b.humanOnly !== "boolean") return fail(422, "validation", "humanOnly must be true or false")
  if (b.move !== undefined && b.move !== -1 && b.move !== 1) return fail(422, "validation", "move must be -1 (up) or 1 (down)")
  if (b.name === undefined && b.humanOnly === undefined && b.move === undefined) return fail(422, "validation", "nothing to change (name, humanOnly or move)")
  if ((b.name !== undefined || b.humanOnly !== undefined) && b.confirmedByOwner !== true) return needsOwner(["renaming a stage or changing 'só humano'"])
  if (b.name !== undefined || b.humanOnly !== undefined) {
    const e = await updateStage(db, ids, b.stageId, { name: b.name as string | undefined, humanOnly: b.humanOnly as boolean | undefined })
    if (e) return stageFail(e)
  }
  if (b.move !== undefined) await moveStage(db, ids, b.stageId, b.move as -1 | 1)
  const after = await stageInfo(db, b.stageId)
  await audit(db, a, {
    action: "stage.update",
    targetType: "stage",
    targetId: before.id,
    before: { name: before.name, humanOnly: before.human_only, position: before.position },
    after: after && { name: after.name, humanOnly: after.human_only, position: after.position },
    confirmed: b.confirmedByOwner === true,
  })
  return { status: 200, body: { ok: true, stage: after && { id: after.id, name: after.name, humanOnly: after.human_only, position: after.position, kind: after.kind } } }
}

export async function cardValueApi(db: Db, a: Actor, contactId: string, raw: unknown): Promise<Res> {
  if (!UUID.test(contactId)) return fail(404, "not_found", "contact not found")
  const b = body(raw, ["value", "title", "confirmedByOwner"])
  if (isRes(b)) return b
  if (b.value === undefined) return fail(422, "validation", "value is required (in reais, or null to clear)")
  if (b.value !== null && (typeof b.value !== "number" || !Number.isFinite(b.value) || b.value < 0 || b.value > 100_000_000)) return fail(422, "validation", "value must be a number of reais (0 or more), or null")
  if (b.title !== undefined && (typeof b.title !== "string" || b.title.length > 80)) return fail(422, "validation", "title must be text up to 80 characters")
  const [c] = await db.query<{ id: string; user_id: string; account_id: string }>(
    `select c.id, acc.user_id, acc.id account_id from contacts c join ig_accounts acc on acc.id = c.ig_account_id where c.id = $1`,
    [contactId],
  )
  if (!c) return fail(404, "not_found", "contact not found")
  if (c.user_id !== a.userId) return fail(403, "forbidden", "that contact does not belong to this installation's owner")
  if (b.confirmedByOwner !== true) return needsOwner(["changing a card's value"])
  await ensureDeal(db, c.id)
  const deal = await contactDeal(db, c.id)
  if (!deal) return fail(404, "not_found", "this contact has no card")
  const read = async () => (await db.query<{ value_cents: string | null; title: string | null }>(`select value_cents::text value_cents, title from crm_deals where id = $1`, [deal.id]))[0]
  const before = await read()
  const cents = b.value === null ? null : Math.round((b.value as number) * 100)
  const title = typeof b.title === "string" ? b.title : before.title
  await setDealValue(db, [c.account_id], deal.id, cents, title)
  const view = (d: { value_cents: string | null; title: string | null }) => ({ valueCents: d.value_cents === null ? null : Number(d.value_cents), title: d.title })
  const after = await read()
  await audit(db, a, { action: "card.value", targetType: "contact", targetId: c.id, before: view(before), after: view(after), confirmed: true })
  return { status: 200, body: { ok: true, contactId: c.id, accountId: c.account_id, card: view(after) } }
}
