// Coordinator API, phase E (writing, approved by the owner on 04/12): move a person's card and
// change their tags. Each change needs { confirmedByOwner: true }, stays in the contact's own
// account and is audited.
//
//   POST /contacts/{id}/card   { stageId, lostReason?, expectedUpdatedAt?, confirmedByOwner }
//   POST /contacts/{id}/tags   { add?: [], remove?: [], confirmedByOwner }

import type { Db } from "./db"
import { contactDeal, ensureDeal, moveDeal, MAX_LOST_REASON } from "./crm"
import { addContactTag, removeContactTag } from "./contact-fields"
import { tagName } from "./ai/contact-data"
import { audit, fail, isRes, needsOwner, object, type Actor, type Res } from "./coordinator-agents"

const UUID = /^[0-9a-f-]{36}$/i
export const MAX_TAG_CHANGES = 10

async function contactOr(db: Db, userId: string, id: string): Promise<{ id: string; account_id: string } | Res> {
  if (!UUID.test(id)) return fail(404, "not_found", "contact not found")
  const [c] = await db.query<{ id: string; account_id: string; user_id: string }>(
    `select c.id, acc.id account_id, acc.user_id from contacts c join ig_accounts acc on acc.id = c.ig_account_id where c.id = $1`,
    [id],
  )
  if (!c) return fail(404, "not_found", "contact not found")
  if (c.user_id !== userId) return fail(403, "forbidden", "that contact does not belong to this installation's owner")
  return c
}

function only(b: Record<string, unknown>, allowed: string[]): Res | null {
  for (const k of Object.keys(b)) if (!allowed.includes(k)) return fail(422, "validation", `unknown field ${k}; allowed: ${allowed.join(", ")}`)
  return null
}

export async function moveCardApi(db: Db, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  const c = await contactOr(db, a.userId, rawId)
  if (isRes(c)) return c
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  const bad = only(b, ["stageId", "lostReason", "expectedUpdatedAt", "confirmedByOwner"])
  if (bad) return bad
  if (typeof b.stageId !== "string" || !UUID.test(b.stageId)) return fail(422, "validation", "stageId is required (see GET /crm/pipeline)")
  if (b.lostReason !== undefined && typeof b.lostReason !== "string") return fail(422, "validation", "lostReason must be text")
  if (typeof b.lostReason === "string" && b.lostReason.trim().length > MAX_LOST_REASON) return fail(422, "limit", `lostReason is limited to ${MAX_LOST_REASON} characters`)
  if (b.expectedUpdatedAt !== undefined && (typeof b.expectedUpdatedAt !== "string" || Number.isNaN(Date.parse(b.expectedUpdatedAt)))) {
    return fail(422, "validation", "expectedUpdatedAt must be the card's updatedAt as you read it")
  }
  if (b.confirmedByOwner !== true) return needsOwner(["moving a card"])
  await ensureDeal(db, c.id)
  const before = await contactDeal(db, c.id)
  if (!before) return fail(404, "not_found", "this contact has no card")
  // the stage must be of this contact's own funnel: another account's stage is not found
  if (!before.stages.some((s) => s.id === b.stageId)) return fail(404, "not_found", "that stage is not in this contact's funnel")
  const r = await moveDeal(db, {
    dealId: before.id,
    accountIds: [c.account_id],
    stageId: b.stageId,
    lostReason: typeof b.lostReason === "string" ? b.lostReason : null,
    expectedUpdatedAt: (b.expectedUpdatedAt as string | undefined) ?? null,
    // the owner decided it: it counts as a person's move
    actor: { by: "human" },
  })
  if (!r.ok) {
    if (r.error === "stale") return fail(409, "stale", "the card changed since you read it; read it again")
    if (r.error === "reason_required") return fail(422, "reason_required", "moving to a lost stage needs lostReason")
    if (r.error === "open_elsewhere") return fail(409, "open_elsewhere", "this contact already has another open card")
    return fail(404, "not_found", "card or stage not found")
  }
  const after = await contactDeal(db, c.id)
  const name = (id: string | undefined) => before.stages.find((s) => s.id === id)?.name ?? null
  await audit(db, a, {
    action: "card.move",
    targetType: "contact",
    targetId: c.id,
    before: { stage: name(before.stage_id), status: before.status },
    after: { stage: name(after?.stage_id), status: after?.status },
    confirmed: true,
  })
  return {
    status: 200,
    body: { ok: true, contactId: c.id, accountId: c.account_id, card: after && { id: after.id, stageId: after.stage_id, stage: name(after.stage_id), status: after.status, updatedAt: after.updated_at } },
  }
}

export async function changeTagsApi(db: Db, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  const c = await contactOr(db, a.userId, rawId)
  if (isRes(c)) return c
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  const bad = only(b, ["add", "remove", "confirmedByOwner"])
  if (bad) return bad
  const list = (v: unknown, k: string): string[] | Res => {
    if (v === undefined) return []
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) return fail(422, "validation", `${k} must be a list of tag names`)
    if (v.length > MAX_TAG_CHANGES) return fail(422, "limit", `at most ${MAX_TAG_CHANGES} tags in ${k}`)
    const names = (v as string[]).map(tagName)
    if (names.some((n) => !n)) return fail(422, "validation", `every name in ${k} must have letters or numbers`)
    return [...new Set(names)]
  }
  const add = list(b.add, "add")
  if (isRes(add)) return add
  const remove = list(b.remove, "remove")
  if (isRes(remove)) return remove
  if (!add.length && !remove.length) return fail(422, "validation", "nothing to change")
  if (b.confirmedByOwner !== true) return needsOwner(["changing tags"])
  const tagsOf = async () =>
    (await db.query<{ name: string }>(`select t.name from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = $1 order by t.name`, [c.id])).map((t) => t.name)
  const before = await tagsOf()
  // tags belong to the contact's account: the same name in another account is another tag
  for (const n of add) await addContactTag(db, a.userId, c.id, n)
  for (const n of remove) await removeContactTag(db, a.userId, c.id, n)
  const after = await tagsOf()
  await audit(db, a, { action: "tags.change", targetType: "contact", targetId: c.id, before: { tags: before }, after: { tags: after }, confirmed: true })
  return { status: 200, body: { ok: true, contactId: c.id, accountId: c.account_id, tags: after } }
}
