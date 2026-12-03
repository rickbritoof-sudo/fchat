"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { getActionT } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { updateLesson } from "@/server/ai/lessons"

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
