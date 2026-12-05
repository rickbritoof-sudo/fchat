// Coordinator API, posts panel (phase 1, reading):
//   GET /accounts/{accountId}/posts?status=&limit=&cursor=
//   GET /accounts/{accountId}/posts/{postId}
// Always for one account. A post of another account answers 404.
// Phase 2 (writing, see posts-write.ts and switches.ts):
//   POST   /accounts/{accountId}/posts                 create a draft (never published); with `destinations` (other account ids) one draft per destination
//   POST   /accounts/{accountId}/posts/{postId}/approve  { confirmedByOwner: true }
//   DELETE /accounts/{accountId}/posts/{postId}
//   GET    /accounts/{accountId}/switches
//   PATCH  /accounts/{accountId}/switches              { module, enabled, confirmedByOwner: true }

import type { Db } from "./db"
import { accountOr, type ReadResponse } from "./coordinator-read"
import type { Actor } from "./coordinator-agents"
import { cancelSchedule, schedulePost } from "./posts-schedule"
import { listThreadsReplies } from "./threads-replies"
import { approveTrigger, createTrigger, deleteTrigger, disableTrigger, getTrigger, listTriggers, triggerView, updateTrigger } from "./threads-triggers"
import { approveAutoReply, disableAutoReply, getAutoReply } from "./threads-auto"
import { approvePost, createDraft, createDraftGroup, deletePost } from "./posts-write"
import { getSwitches, setSwitch, SWITCH_DEFAULT, SWITCH_MODULES, type SwitchModule } from "./switches"
import { decodeCursor, getPost, listAttempts, listPosts, listSiblings, POST_STATUSES, postView, previewCaption, type PostStatus } from "./social-posts"

const fail = (status: number, code: string, message: string): ReadResponse => ({ status, body: { ok: false, error: { code, message } } })
const isFail = (x: unknown): x is ReadResponse => typeof x === "object" && x !== null && "status" in x && "body" in x

export async function accountPostsRead(db: Db, userId: string, rawAccount: string, q: URLSearchParams): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, rawAccount)
  if (isFail(acc)) return acc
  const wanted = (q.get("status") ?? "").split(",").map((s) => s.trim()).filter(Boolean)
  if (wanted.some((s) => !(POST_STATUSES as readonly string[]).includes(s))) return fail(422, "validation", `status must be one of ${POST_STATUSES.join(", ")}`)
  const n = Number(q.get("limit"))
  const limit = q.get("limit") !== null && Number.isFinite(n) ? Math.min(100, Math.max(1, Math.round(n))) : 50
  const rawCursor = q.get("cursor")
  const cursor = rawCursor ? decodeCursor(rawCursor) : undefined
  if (rawCursor && !cursor) return fail(422, "validation", "cursor is not valid (use next from the previous page)")
  const r = await listPosts(db, userId, acc.id, { statuses: wanted as PostStatus[], limit, cursor: cursor ?? undefined })
  return { status: 200, body: { ok: true, accountId: acc.id, posts: r.posts.map(postView), next: r.next } }
}

export async function accountPostRead(db: Db, userId: string, rawAccount: string, postId: string): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, rawAccount)
  if (isFail(acc)) return acc
  const p = await getPost(db, userId, acc.id, postId)
  if (!p) return fail(404, "not_found", "post not found")
  const v = postView(p)
  return { status: 200, body: { ok: true, post: { ...v, preview: { type: v.type, accountId: acc.id, caption: previewCaption(p), mediaUrls: v.mediaUrls }, attemptsLog: await listAttempts(db, p.id), siblings: await listSiblings(db, userId, p) } } }
}

// ─── phase 2: writing ────────────────────────────────────────────────────

const obj = (raw: unknown) => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null)
const needsOwner = (what: string): ReadResponse => fail(422, "owner_confirmation_required", `${what} needs the owner's yes: send { confirmedByOwner: true } only after the owner said yes`)
const fromWrite = (r: { ok: true; [k: string]: unknown } | { ok: false; status: number; code: string; message: string }): ReadResponse =>
  r.ok ? { status: 200, body: r } : fail(r.status, r.code, r.message)

export async function createPostApi(db: Db, actor: Actor, rawAccount: string, body: unknown, now?: Date): Promise<ReadResponse> {
  const acc = await accountOr(db, actor.userId, rawAccount)
  if (isFail(acc)) return acc
  const dest = obj(body)?.destinations
  if (dest !== undefined && !(Array.isArray(dest) && dest.length === 0)) {
    // several destinations: one draft per destination account, each with its own approval and publish
    const r = await createDraftGroup(db, actor, acc.id, dest, body, { createdBy: "coordinator", now })
    if (r.ok) return { status: 200, body: r }
    const failed = fail(r.status, r.code, r.message)
    return "destinations" in r ? { ...failed, body: { ...(failed.body as object), destinations: r.destinations } } : failed
  }
  return fromWrite(await createDraft(db, actor, acc.id, body, { createdBy: "coordinator", now }))
}

export async function approvePostApi(db: Db, actor: Actor, rawAccount: string, postId: string, body: unknown): Promise<ReadResponse> {
  const acc = await accountOr(db, actor.userId, rawAccount)
  if (isFail(acc)) return acc
  if (obj(body)?.confirmedByOwner !== true) return needsOwner("approving a post")
  return fromWrite(await approvePost(db, actor, acc.id, postId))
}

export async function deletePostApi(db: Db, actor: Actor, rawAccount: string, postId: string): Promise<ReadResponse> {
  const acc = await accountOr(db, actor.userId, rawAccount)
  if (isFail(acc)) return acc
  return fromWrite(await deletePost(db, actor, acc.id, postId))
}

export async function switchesRead(db: Db, userId: string, rawAccount: string): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, rawAccount)
  if (isFail(acc)) return acc
  const sw = await getSwitches(db, acc.id)
  return {
    status: 200,
    body: {
      ok: true,
      accountId: acc.id,
      switches: Object.fromEntries(SWITCH_MODULES.map((m) => [m, sw[m].enabled])),
      // false = nobody set it yet, it is the default (posts and publishing start off)
      explicit: Object.fromEntries(SWITCH_MODULES.map((m) => [m, sw[m].set])),
      defaults: SWITCH_DEFAULT,
    },
  }
}

export async function switchesPatchApi(db: Db, actor: Actor, rawAccount: string, body: unknown): Promise<ReadResponse> {
  const acc = await accountOr(db, actor.userId, rawAccount)
  if (isFail(acc)) return acc
  const b = obj(body)
  if (!b || typeof b.module !== "string" || !(SWITCH_MODULES as readonly string[]).includes(b.module) || typeof b.enabled !== "boolean") {
    return fail(422, "validation", `send { module: ${SWITCH_MODULES.join("|")}, enabled: true|false, confirmedByOwner: true }`)
  }
  if (b.confirmedByOwner !== true) return needsOwner("changing a switch")
  await setSwitch(db, actor, acc.id, b.module as SwitchModule, b.enabled)
  return switchesRead(db, actor.userId, acc.id)
}

export async function schedulePostApi(db: Db, actor: Actor, rawAccount: string, postId: string, body: unknown, now?: Date): Promise<ReadResponse> {
  const acc = await accountOr(db, actor.userId, rawAccount)
  if (isFail(acc)) return acc
  return fromWrite(await schedulePost(db, actor, acc.id, postId, obj(body)?.scheduledAt, now))
}

export async function cancelScheduleApi(db: Db, actor: Actor, rawAccount: string, postId: string): Promise<ReadResponse> {
  const acc = await accountOr(db, actor.userId, rawAccount)
  if (isFail(acc)) return acc
  return fromWrite(await cancelSchedule(db, actor, acc.id, postId))
}

/** GET /accounts/{accountId}/threads/replies?status=&limit= : replies people left under this Threads account's posts (read only). */
export async function threadsRepliesRead(db: Db, userId: string, rawAccount: string, q: URLSearchParams): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, rawAccount)
  if (isFail(acc)) return acc
  const [row] = await db.query<{ platform: string }>(`select platform from ig_accounts where id = $1 and user_id = $2`, [acc.id, userId])
  if (row?.platform !== "threads") return fail(422, "unsupported_platform", "this account is not a Threads profile")
  const status = q.get("status")
  if (status && !["new", "ignored", "matched", "replied", "failed"].includes(status)) return fail(422, "validation", "status must be new, ignored, matched, replied or failed")
  const n = Number(q.get("limit"))
  return { status: 200, body: { ok: true, accountId: acc.id, replies: await listThreadsReplies(db, acc.id, { status: status ?? undefined, limit: q.get("limit") !== null && Number.isFinite(n) ? n : 50 }) } }
}

// ─── Threads triggers (phase 6b): public reply with the owner's text ──────

type Tw = { ok: true; [k: string]: unknown } | { ok: false; status: number; code: string; message: string }
const fromTw = (r: Tw): ReadResponse => (r.ok ? { status: 200, body: r } : fail(r.status, r.code, r.message))

export async function threadsTriggersRead(db: Db, userId: string, rawAccount: string, triggerId?: string): Promise<ReadResponse> {
  const acc = await accountOr(db, userId, rawAccount)
  if (isFail(acc)) return acc
  if (triggerId) {
    const t = await getTrigger(db, userId, acc.id, triggerId)
    return t ? { status: 200, body: { ok: true, trigger: triggerView(t) } } : fail(404, "not_found", "trigger not found")
  }
  return { status: 200, body: { ok: true, accountId: acc.id, delivery: "public_reply", triggers: (await listTriggers(db, userId, acc.id)).map(triggerView) } }
}

export async function threadsTriggerWrite(db: Db, actor: Actor, rawAccount: string, op: "create" | "update" | "approve" | "disable" | "delete", triggerId: string | undefined, body: unknown): Promise<ReadResponse> {
  const acc = await accountOr(db, actor.userId, rawAccount)
  if (isFail(acc)) return acc
  if (op === "create") return fromTw(await createTrigger(db, actor, acc.id, body, "coordinator"))
  if (!triggerId) return fail(404, "not_found", "trigger not found")
  if (op === "update") return fromTw(await updateTrigger(db, actor, acc.id, triggerId, body))
  // turning a trigger on is the owner's yes: nothing answers anyone in public without it
  if (op === "approve") return obj(body)?.confirmedByOwner === true ? fromTw(await approveTrigger(db, actor, acc.id, triggerId)) : needsOwner("turning on a Threads trigger")
  if (op === "disable") return fromTw(await disableTrigger(db, actor, acc.id, triggerId))
  return fromTw(await deleteTrigger(db, actor, acc.id, triggerId))
}

// ─── Threads: answer any reply (phase 6c): the account's AI agent, in public ──────

export async function threadsAutoReplyApi(db: Db, actor: Actor, rawAccount: string, op: "read" | "approve" | "disable", body: unknown): Promise<ReadResponse> {
  const acc = await accountOr(db, actor.userId, rawAccount)
  if (isFail(acc)) return acc
  if (op === "read") return fromTw(await getAutoReply(db, actor.userId, acc.id))
  // nothing answers people in public without the owner's yes
  if (op === "approve") return obj(body)?.confirmedByOwner === true ? fromTw(await approveAutoReply(db, actor, acc.id)) : needsOwner("turning on answers to every Threads reply")
  return fromTw(await disableAutoReply(db, actor, acc.id))
}
