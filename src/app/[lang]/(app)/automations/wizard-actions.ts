"use server"

import { redirect } from "next/navigation"
import { getDb } from "@/server/db"
import { deleteAutomation, saveAutomation, type SaveResult } from "@/server/automations"
import { requireUser } from "@/server/session"
import { requestLocale } from "@/server/i18n"
import { createFlowAutomation, saveFlowTrigger, type TriggerResult } from "@/server/flow-draft"
import type { Wizard } from "@/lib/wizard"

export async function saveWizardAction(id: string | null, wizard: Wizard, publish: boolean): Promise<SaveResult> {
  const [user, locale] = await Promise.all([requireUser(), requestLocale()])
  return saveAutomation(await getDb(), user.id, id, wizard, publish, locale)
}

export async function deleteAutomationAction(id: string) {
  const user = await requireUser()
  await deleteAutomation(await getDb(), user.id, id)
  redirect("/automations")
}

/** "Visual" on a new automation: creates the draft and opens the editor. */
export async function createFlowAction(accountId: string, name: string): Promise<{ ok: false; error: "name" | "account" } | never> {
  const [user, locale] = await Promise.all([requireUser(), requestLocale()])
  const r = await createFlowAutomation(await getDb(), user.id, { name, accountId }, locale)
  if (!r.ok) return r
  redirect(`/automations/${r.id}/flow`)
}

export async function saveTriggerAction(id: string, wizard: Wizard): Promise<TriggerResult> {
  const [user, locale] = await Promise.all([requireUser(), requestLocale()])
  return saveFlowTrigger(await getDb(), user.id, id, wizard, locale)
}
