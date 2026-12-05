// Coordinator API: the contacts' catalog (tags, fields and saved segments) and one contact's
// field values: the same things the Contacts screen edits.
//
//   GET    /catalog                                        { tags, fields, segments }
//   POST   /contacts/{id}/field   { key, value, confirmedByOwner }       value "" clears it
//   POST   /catalog/tags          { name }
//   PATCH  /catalog/tags          { name, rename?, color?: <color>|null, confirmedByOwner }
//   DELETE /catalog/tags          { name, confirmedByOwner }
//   POST   /catalog/fields        { label, type?, options?: [..] }
//   PATCH  /catalog/fields        { key, label, confirmedByOwner }
//   DELETE /catalog/fields        { key, confirmedByOwner }
//   POST   /catalog/segments      { name, filter: { q?, tag?, source?, email?, optIn? } }
//   DELETE /catalog/segments      { id, confirmedByOwner }
//
// Creating something new is free (the owner can undo it). Changing a person's data, renaming
// (which merges tags with the same name) and deleting need { confirmedByOwner: true }. Tags and
// fields are kept for all of the owner's accounts at once, as the panel does. Everything is audited.

import type { Db } from "./db"
import { audit, fail, isRes, needsOwner, object, type Actor, type Res } from "./coordinator-agents"
import {
  createUserField,
  createUserTag,
  deleteUserField,
  deleteUserTag,
  FIELD_TYPES,
  listUserFields,
  listUserTags,
  renameUserField,
  renameUserTag,
  setContactField,
  setUserTagColor,
  type FieldType,
} from "./contact-fields"
import { createSegment, deleteSegment, listSegments, type SegmentFilter } from "./contact-segments"
import { isTagColor } from "../lib/tag-colors"
import { tagName } from "./ai/contact-data"

const UUID = /^[0-9a-f-]{36}$/i

function body(raw: unknown, allowed: string[]): Record<string, unknown> | Res {
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  for (const k of Object.keys(b)) if (!allowed.includes(k)) return fail(422, "validation", `unknown field ${k}; allowed: ${allowed.join(", ")}`)
  return b
}
const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() && v.length <= max ? v : null)

export async function catalogRead(db: Db, userId: string): Promise<Res> {
  const [tags, fields, segments] = await Promise.all([listUserTags(db, userId), listUserFields(db, userId), listSegments(db, userId)])
  return {
    status: 200,
    body: {
      tags,
      fields: fields.map((f) => ({ key: f.key, label: f.label, type: f.type, options: f.options ?? null, filled: f.filled })),
      segments,
      tagColors: ["blue", "green", "orange", "violet", "yellow", "red", "gray"],
      fieldTypes: FIELD_TYPES,
    },
  }
}

export async function contactFieldApi(db: Db, a: Actor, contactId: string, raw: unknown): Promise<Res> {
  if (!UUID.test(contactId)) return fail(404, "not_found", "contact not found")
  const b = body(raw, ["key", "value", "confirmedByOwner"])
  if (isRes(b)) return b
  const key = text(b.key, 40)
  if (!key) return fail(422, "validation", "key is required (see GET /catalog)")
  if (typeof b.value !== "string") return fail(422, "validation", "value must be text (empty clears the field)")
  const [c] = await db.query<{ id: string; user_id: string; account_id: string }>(
    `select c.id, acc.user_id, acc.id account_id from contacts c join ig_accounts acc on acc.id = c.ig_account_id where c.id = $1`,
    [contactId],
  )
  if (!c) return fail(404, "not_found", "contact not found")
  if (c.user_id !== a.userId) return fail(403, "forbidden", "that contact does not belong to this installation's owner")
  if (b.confirmedByOwner !== true) return needsOwner(["changing a contact's data"])
  const valueOf = async () =>
    (await db.query<{ value: string }>(
      `select v.value from contact_field_values v join custom_fields f on f.id = v.field_id where v.contact_id = $1 and f.key = $2`,
      [c.id, key],
    ))[0]?.value ?? null
  const before = await valueOf()
  const ok = await setContactField(db, a.userId, c.id, key, b.value)
  if (!ok) return fail(422, "validation", "unknown field, or the value is not one of the options (see GET /catalog)")
  const after = await valueOf()
  await audit(db, a, { action: "contact.field", targetType: "contact", targetId: c.id, before: { [key]: before }, after: { [key]: after }, confirmed: true })
  return { status: 200, body: { ok: true, contactId: c.id, accountId: c.account_id, key, value: after } }
}

export async function catalogTagApi(db: Db, a: Actor, method: "POST" | "PATCH" | "DELETE", raw: unknown): Promise<Res> {
  const b = body(raw, ["name", "rename", "color", "confirmedByOwner"])
  if (isRes(b)) return b
  const name = typeof b.name === "string" ? tagName(b.name) : ""
  if (!name) return fail(422, "validation", "name is required")
  if (method === "POST") {
    if (b.rename !== undefined || b.color !== undefined) return fail(422, "validation", "to rename or color a tag use PATCH")
    await createUserTag(db, a.userId, name)
    await audit(db, a, { action: "tag.create", targetType: "tag", targetId: name, after: { name }, confirmed: false })
    return { status: 201, body: { ok: true, name } }
  }
  const exists = (await listUserTags(db, a.userId)).some((t) => t.name === name)
  if (!exists) return fail(404, "not_found", "tag not found (see GET /catalog)")
  if (method === "DELETE") {
    if (b.confirmedByOwner !== true) return needsOwner(["deleting a tag"])
    await deleteUserTag(db, a.userId, name)
    await audit(db, a, { action: "tag.delete", targetType: "tag", targetId: name, before: { name }, confirmed: true })
    return { status: 200, body: { ok: true } }
  }
  const to = b.rename === undefined ? null : typeof b.rename === "string" ? tagName(b.rename) : ""
  if (to === "") return fail(422, "validation", "rename must be a tag name")
  if (b.color !== undefined && b.color !== null && !isTagColor(b.color)) return fail(422, "validation", "color must be blue, green, orange, violet, yellow, red, gray or null")
  if (to === null && b.color === undefined) return fail(422, "validation", "nothing to change (rename or color)")
  if (b.confirmedByOwner !== true) return needsOwner(["renaming or coloring a tag"])
  let current = name
  if (to && to !== name) {
    await renameUserTag(db, a.userId, name, to)
    current = to
  }
  if (b.color !== undefined) await setUserTagColor(db, a.userId, current, b.color as never)
  await audit(db, a, { action: "tag.update", targetType: "tag", targetId: current, before: { name }, after: { name: current, color: b.color ?? undefined }, confirmed: true })
  return { status: 200, body: { ok: true, name: current } }
}

export async function catalogFieldApi(db: Db, a: Actor, method: "POST" | "PATCH" | "DELETE", raw: unknown): Promise<Res> {
  const b = body(raw, ["label", "type", "options", "key", "confirmedByOwner"])
  if (isRes(b)) return b
  if (method === "POST") {
    const label = text(b.label, 60)
    if (!label) return fail(422, "validation", "label is required (up to 60 characters)")
    const type = (b.type ?? "text") as string
    if (!(FIELD_TYPES as readonly string[]).includes(type)) return fail(422, "validation", `type must be one of ${FIELD_TYPES.join(", ")}`)
    if (b.options !== undefined && (!Array.isArray(b.options) || b.options.some((o) => typeof o !== "string"))) return fail(422, "validation", "options must be a list of texts")
    const err = await createUserField(db, a.userId, label, type as FieldType, (b.options as string[] | undefined) ?? [])
    if (err === "exists") return fail(409, "exists", "a field with that name already exists")
    if (err === "bad_options") return fail(422, "validation", "a choice field needs 2 to 12 different options")
    if (err) return fail(422, "validation", "the label needs letters or numbers")
    await audit(db, a, { action: "field.create", targetType: "field", targetId: label, after: { label, type }, confirmed: false })
    return { status: 201, body: { ok: true, fields: (await listUserFields(db, a.userId)).map((f) => ({ key: f.key, label: f.label, type: f.type })) } }
  }
  const key = text(b.key, 40)
  if (!key) return fail(422, "validation", "key is required (see GET /catalog)")
  const found = (await listUserFields(db, a.userId)).find((f) => f.key === key)
  if (!found) return fail(404, "not_found", "field not found (see GET /catalog)")
  if (method === "DELETE") {
    if (b.confirmedByOwner !== true) return needsOwner(["deleting a field (its values on all contacts are lost)"])
    await deleteUserField(db, a.userId, key)
    await audit(db, a, { action: "field.delete", targetType: "field", targetId: key, before: { label: found.label, filled: found.filled }, confirmed: true })
    return { status: 200, body: { ok: true } }
  }
  const label = text(b.label, 60)
  if (!label) return fail(422, "validation", "label is required (up to 60 characters)")
  if (b.confirmedByOwner !== true) return needsOwner(["renaming a field"])
  await renameUserField(db, a.userId, key, label)
  await audit(db, a, { action: "field.rename", targetType: "field", targetId: key, before: { label: found.label }, after: { label: label.trim() }, confirmed: true })
  return { status: 200, body: { ok: true, key, label: label.trim() } }
}

export async function catalogSegmentApi(db: Db, a: Actor, method: "POST" | "DELETE", raw: unknown): Promise<Res> {
  const b = body(raw, ["name", "filter", "id", "confirmedByOwner"])
  if (isRes(b)) return b
  if (method === "POST") {
    const name = text(b.name, 40)
    if (!name) return fail(422, "validation", "name is required (up to 40 characters)")
    const f = object(b.filter)
    if (!f) return fail(422, "validation", "filter must be an object: { q?, tag?, source?, email?, optIn? }")
    const r = await createSegment(db, a.userId, name, f as SegmentFilter)
    if (r === "exists") return fail(409, "exists", "a segment with that name already exists")
    if (r === "too_many") return fail(422, "limit", "segment limit reached")
    if (r === "empty") return fail(422, "validation", "the filter has nothing to filter by")
    if (r !== "ok") return fail(422, "validation", "invalid name")
    await audit(db, a, { action: "segment.create", targetType: "segment", targetId: name, after: { name, filter: f }, confirmed: false })
    return { status: 201, body: { ok: true, segments: await listSegments(db, a.userId) } }
  }
  const id = typeof b.id === "string" && UUID.test(b.id) ? b.id : null
  if (!id) return fail(422, "validation", "id is required (see GET /catalog)")
  const found = (await listSegments(db, a.userId)).find((s) => s.id === id)
  if (!found) return fail(404, "not_found", "segment not found")
  if (b.confirmedByOwner !== true) return needsOwner(["deleting a segment"])
  await deleteSegment(db, a.userId, id)
  await audit(db, a, { action: "segment.delete", targetType: "segment", targetId: id, before: { name: found.name, filter: found.filter }, confirmed: true })
  return { status: 200, body: { ok: true } }
}
