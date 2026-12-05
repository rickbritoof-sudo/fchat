"use server"

import { refresh } from "next/cache"
import { getDb } from "@/server/db"
import { requireUser } from "@/server/session"
import type { Actor } from "@/server/coordinator-agents"
import { approvePost, createDraft, createDraftGroup, deletePost } from "@/server/posts-write"
import { publisherFor } from "@/server/instagram-publish"
import { publishNow } from "@/server/posts-publish"
import { cancelSchedule, schedulePost } from "@/server/posts-schedule"
import { secrets } from "@/server/config"
import { setSwitch, SWITCH_MODULES, type SwitchModule } from "@/server/switches"

export type Result = { ok: true; processing?: boolean } | { ok: false; error: string }

/** The owner on the page. Only the owner's own accounts are reachable. */
async function owner(accountId: string) {
  const user = await requireUser()
  const db = await getDb()
  const [acc] = await db.query<{ id: string }>(`select id from ig_accounts where id::text = $1 and user_id = $2`, [String(accountId).slice(0, 40), user.id])
  const actor: Actor = { userId: user.id, keyId: null, keyName: "panel" }
  return { db, actor, accountId: acc?.id ?? null }
}

const done = (r: { ok: true } | { ok: false; message: string }): Result => {
  refresh()
  return r.ok ? { ok: true } : { ok: false, error: r.message }
}
const NOT_FOUND: Result = { ok: false, error: "not found" }

export async function createDraftAction(accountId: string, input: { type: string; mediaUrls: string; caption: string; hashtags: string; firstComment: string }, destinationIds: string[] = []): Promise<Result> {
  const { db, actor, accountId: id } = await owner(accountId)
  if (!id) return NOT_FOUND
  const mediaUrls = String(input.mediaUrls ?? "").split(/\s+/).filter(Boolean).slice(0, 20)
  const body = { type: input.type, mediaUrls, caption: String(input.caption ?? "").slice(0, 5000), hashtags: String(input.hashtags ?? "").slice(0, 2000), firstComment: String(input.firstComment ?? "").slice(0, 5000) }
  const others = (Array.isArray(destinationIds) ? destinationIds : []).map((x) => String(x).slice(0, 40)).slice(0, 5)
  if (others.length) {
    // one draft per destination, each approved and published on its own
    const g = await createDraftGroup(db, actor, id, others, body, { createdBy: "panel" })
    if (g.ok) return done({ ok: true })
    const why = "destinations" in g ? g.destinations.filter((d) => !d.ok).map((d) => `${d.platform ?? d.accountId}: ${d.error}`).join(" · ") : ""
    return done({ ok: false, message: why || g.message })
  }
  const r = await createDraft(db, actor, id, body, { createdBy: "panel" })
  return done(r)
}

/** The owner clicking Approve is the owner's yes. It does not publish. */
export async function approvePostAction(accountId: string, postId: string): Promise<Result> {
  const { db, actor, accountId: id } = await owner(accountId)
  if (!id) return NOT_FOUND
  return done(await approvePost(db, actor, id, String(postId).slice(0, 40)))
}

export async function deletePostAction(accountId: string, postId: string): Promise<Result> {
  const { db, actor, accountId: id } = await owner(accountId)
  if (!id) return NOT_FOUND
  return done(await deletePost(db, actor, id, String(postId).slice(0, 40)))
}

export async function setSwitchAction(accountId: string, module: string, enabled: boolean): Promise<Result> {
  const { db, actor, accountId: id } = await owner(accountId)
  if (!id || !(SWITCH_MODULES as readonly string[]).includes(module)) return NOT_FOUND
  await setSwitch(db, actor, id, module as SwitchModule, Boolean(enabled))
  refresh()
  return { ok: true }
}

/**
 * The owner clicking "Publish now" on a post the owner approved. The same rules as the API:
 * switches first, then Meta. Nothing is sent if publishing is off.
 */
export async function publishPostAction(accountId: string, postId: string): Promise<Result> {
  const { db, actor, accountId: id } = await owner(accountId)
  if (!id) return NOT_FOUND
  const r = await publishNow({ db, encKey: await secrets.tokenEncKey(), publisherFor }, actor, id, String(postId).slice(0, 40))
  refresh()
  if (r.body.ok) return { ok: true, processing: "processing" in r.body }
  return { ok: false, error: r.body.error.message }
}

/** The owner schedules a post they approved. Brasília time (what the page's date field means). */
export async function schedulePostAction(accountId: string, postId: string, at: string): Promise<Result> {
  const { db, actor, accountId: id } = await owner(accountId)
  if (!id) return NOT_FOUND
  return done(await schedulePost(db, actor, id, String(postId).slice(0, 40), String(at).slice(0, 40)))
}

export async function cancelScheduleAction(accountId: string, postId: string): Promise<Result> {
  const { db, actor, accountId: id } = await owner(accountId)
  if (!id) return NOT_FOUND
  return done(await cancelSchedule(db, actor, id, String(postId).slice(0, 40)))
}
