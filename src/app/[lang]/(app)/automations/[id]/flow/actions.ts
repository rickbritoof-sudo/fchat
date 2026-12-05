"use server"

import { revalidatePath } from "next/cache"
import { getDb } from "@/server/db"
import { publishFlow, resetToForm, saveFlowDraft, type DraftResult, type PublishResult } from "@/server/flow-draft"
import { requireUser } from "@/server/session"
import { requestLocale } from "@/server/i18n"

export async function saveFlowDraftAction(id: string, graph: unknown): Promise<DraftResult> {
  const user = await requireUser()
  return saveFlowDraft(await getDb(), user.id, id, graph)
}

/** The owner pressing "Activar": saves the drawing first, then validates and publishes it. */
export async function publishFlowAction(id: string, graph: unknown): Promise<PublishResult> {
  const [user, locale] = await Promise.all([requireUser(), requestLocale()])
  const db = await getDb()
  const saved = await saveFlowDraft(db, user.id, id, graph)
  if (!saved.ok)
    return {
      ok: false,
      error: saved.error === "not_found" ? "not_found" : "invalid",
    }
  const r = await publishFlow(db, user.id, id, locale)
  if (r.ok) revalidatePath("/automations")
  return r
}

export async function resetToFormAction(id: string): Promise<boolean> {
  const user = await requireUser()
  return resetToForm(await getDb(), user.id, id)
}
