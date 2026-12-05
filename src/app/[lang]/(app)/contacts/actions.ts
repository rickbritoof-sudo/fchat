"use server"

import { isTagColor } from "@/lib/tag-colors"
import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { getActionT } from "@/server/i18n"
import { requireUser } from "@/server/session"
import {
  addContactTag,
  createUserField,
  setUserTagColor,
  type FieldType,
  createUserTag,
  deleteUserField,
  deleteUserTag,
  removeContactTag,
  renameUserField,
  renameUserTag,
  setContactField,
} from "@/server/contact-fields"

export type Result = { ok: true } | { ok: false; error: string }

const s = (v: unknown, max: number) => String(v ?? "").slice(0, max)

export async function saveContactField(contactId: string, key: string, value: string): Promise<Result> {
  const user = await requireUser()
  const ok = await setContactField(await getDb(), user.id, s(contactId, 40), s(key, 40), s(value, 400))
  refresh()
  return ok ? { ok: true } : { ok: false, error: (await getActionT()).t.contacts.errSave }
}

export async function tagContact(contactId: string, name: string): Promise<Result> {
  const user = await requireUser()
  const ok = await addContactTag(await getDb(), user.id, s(contactId, 40), s(name, 80))
  refresh()
  return ok ? { ok: true } : { ok: false, error: (await getActionT()).t.contacts.errTag }
}

export async function untagContact(contactId: string, name: string): Promise<Result> {
  const user = await requireUser()
  const ok = await removeContactTag(await getDb(), user.id, s(contactId, 40), s(name, 80))
  refresh()
  return ok ? { ok: true } : { ok: false, error: (await getActionT()).t.contacts.errSave }
}

export async function addTag(name: string): Promise<Result> {
  const user = await requireUser()
  const n = await createUserTag(await getDb(), user.id, s(name, 80))
  refresh()
  return n ? { ok: true } : { ok: false, error: (await getActionT()).t.contacts.errTag }
}

export async function renameTag(from: string, to: string): Promise<Result> {
  const user = await requireUser()
  await renameUserTag(await getDb(), user.id, s(from, 80), s(to, 80))
  refresh()
  return { ok: true }
}

export async function removeTag(name: string): Promise<void> {
  const user = await requireUser()
  await deleteUserTag(await getDb(), user.id, s(name, 80))
  refresh()
}

export async function addField(label: string, type: FieldType = "text", options = ""): Promise<Result> {
  const user = await requireUser()
  const t = (await getActionT()).t.contacts
  const list = s(options, 600).split(/[,\n;]/)
  const err = await createUserField(await getDb(), user.id, s(label, 80), type, list)
  refresh()
  return err ? { ok: false, error: err === "exists" ? t.errFieldExists : err === "bad_options" ? t.errFieldOptions : t.errFieldLabel } : { ok: true }
}

export async function setTagColor(name: string, color: string | null): Promise<Result> {
  const user = await requireUser()
  await setUserTagColor(await getDb(), user.id, s(name, 80), color && isTagColor(color) ? color : null)
  refresh()
  return { ok: true }
}

export async function renameField(key: string, label: string): Promise<Result> {
  const user = await requireUser()
  await renameUserField(await getDb(), user.id, s(key, 40), s(label, 80))
  refresh()
  return { ok: true }
}

export async function removeField(key: string): Promise<void> {
  const user = await requireUser()
  await deleteUserField(await getDb(), user.id, s(key, 40))
  refresh()
}
