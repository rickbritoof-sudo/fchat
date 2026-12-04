"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { getActionT } from "@/server/i18n"
import { requireUser } from "@/server/session"
import { addStage, deleteStage, moveDeal, moveStage, setDealValue, updateStage, type StageError } from "@/server/crm"

export type Result = { ok: true } | { ok: false; error: string; stale?: boolean }

const s = (v: unknown, max: number) => String(v ?? "").slice(0, max)

async function scope() {
  const user = await requireUser()
  const db = await getDb()
  const accounts = (await db.query<{ id: string }>(`select id from ig_accounts where user_id = $1`, [user.id])).map((a) => a.id)
  return { user, db, accounts }
}

export async function moveCard(dealId: string, stageId: string, expectedUpdatedAt: string, lostReason?: string): Promise<Result> {
  const { user, db, accounts } = await scope()
  const r = await moveDeal(db, {
    dealId: s(dealId, 40),
    accountIds: accounts,
    stageId: s(stageId, 40),
    expectedUpdatedAt: s(expectedUpdatedAt, 40) || null,
    lostReason: lostReason ? s(lostReason, 200) : null,
    actor: { by: "human", userId: user.id },
  })
  refresh()
  if (r.ok) return r
  const t = (await getActionT()).t.crm
  const msg = { stale: t.errStale, reason_required: t.errReason, human_only: t.errHumanOnly, open_elsewhere: t.errOpenElsewhere, not_found: t.errGeneric }[r.error]
  return { ok: false, error: msg, stale: r.error === "stale" }
}

export async function saveCardValue(dealId: string, value: string): Promise<Result> {
  const { db, accounts } = await scope()
  const n = value.trim() ? Number(value.replace(/\./g, "").replace(",", ".")) : null
  const ok = await setDealValue(db, accounts, s(dealId, 40), n == null || Number.isNaN(n) ? null : Math.round(n * 100), null)
  refresh()
  return ok ? { ok: true } : { ok: false, error: (await getActionT()).t.crm.errGeneric }
}

async function stageResult(e: StageError | null): Promise<Result> {
  refresh()
  if (!e) return { ok: true }
  const t = (await getActionT()).t.crm
  const msg = { bad_name: t.errStageName, too_many: t.errTooMany, not_empty: t.errNotEmpty, last_open: t.errLastOpen, not_found: t.errGeneric }[e]
  return { ok: false, error: msg }
}

export async function createStage(pipelineId: string, name: string): Promise<Result> {
  const { db, accounts } = await scope()
  return stageResult(await addStage(db, accounts, s(pipelineId, 40), s(name, 80)))
}

export async function renameStage(stageId: string, name: string): Promise<Result> {
  const { db, accounts } = await scope()
  return stageResult(await updateStage(db, accounts, s(stageId, 40), { name: s(name, 80) }))
}

export async function setStageHumanOnly(stageId: string, on: boolean): Promise<Result> {
  const { db, accounts } = await scope()
  return stageResult(await updateStage(db, accounts, s(stageId, 40), { humanOnly: Boolean(on) }))
}

export async function reorderStage(stageId: string, dir: number): Promise<Result> {
  const { db, accounts } = await scope()
  return stageResult(await moveStage(db, accounts, s(stageId, 40), dir < 0 ? -1 : 1))
}

export async function removeStage(stageId: string): Promise<Result> {
  const { db, accounts } = await scope()
  return stageResult(await deleteStage(db, accounts, s(stageId, 40)))
}
