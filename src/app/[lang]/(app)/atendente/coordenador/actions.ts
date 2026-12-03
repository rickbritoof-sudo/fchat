"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { getActionT } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { updateLesson } from "@/server/ai/lessons"
import { createKey, revokeKey, type KeyScope } from "@/server/coordinator-keys"

export type DraftResult = { ok: true } | { ok: false; error: string }

/** The owner approves a lesson the coordinator proposed: it starts reaching the prompt. */
export async function approveDraft(id: string): Promise<DraftResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const db = await getDb()
  const rows = await db.query(`select 1 from ai_lessons where id = $1 and user_id = $2 and source in ('coordinator','auto') and not enabled and undone_at is null`, [id, user.id])
  if (!rows.length) return { ok: false, error: t.lessonNotFound }
  await updateLesson(db, user.id, id, { enabled: true })
  refresh()
  return { ok: true }
}

/** The owner rejects it: the draft is deleted. Only unapproved drafts of the coordinator. */
export async function rejectDraft(id: string): Promise<DraftResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const rows = await (await getDb()).query(
    `delete from ai_lessons where id = $1 and user_id = $2 and source in ('coordinator','auto') and not enabled and undone_at is null returning id`,
    [id, user.id],
  )
  refresh()
  return rows.length ? { ok: true } : { ok: false, error: t.lessonNotFound }
}

export type KeyResult = { ok: true; value: string } | { ok: false; error: string }

/** Creates a key for an outside assistant. The value comes back once and is never stored in clear. */
export async function makeKey(name: string, scope: string): Promise<KeyResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const r = await createKey(await getDb(), user.id, { name, scope: scope as KeyScope })
  if (!r.ok) return { ok: false, error: r.error === "name" ? t.coordKeyNeedName : r.error === "limit" ? t.coordKeyLimit : t.coordKeyBadScope }
  refresh()
  return { ok: true, value: r.value }
}

/** Turns off one key; the others keep working. */
export async function removeCoordinatorKey(id: string): Promise<DraftResult> {
  const user = await requireUser()
  const t = (await getActionT()).t.ai
  const done = await revokeKey(await getDb(), user.id, id)
  refresh()
  return done ? { ok: true } : { ok: false, error: t.coordKeyNotFound }
}
