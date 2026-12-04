// Coordinator API, posts panel (phase 1, reading):
//   GET /accounts/{accountId}/posts?status=&limit=&cursor=
//   GET /accounts/{accountId}/posts/{postId}
// Always for one account. A post of another account answers 404. Nothing here changes anything.

import type { Db } from "./db"
import { accountOr, type ReadResponse } from "./coordinator-read"
import { decodeCursor, getPost, listAttempts, listPosts, POST_STATUSES, postView, previewCaption, type PostStatus } from "./social-posts"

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
  return { status: 200, body: { ok: true, post: { ...v, preview: { type: v.type, accountId: acc.id, caption: previewCaption(p), mediaUrls: v.mediaUrls }, attemptsLog: await listAttempts(db, p.id) } } }
}
