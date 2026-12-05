// Posts panel, phase 1 (reading). Posts live in social_posts, always for one connected
// account: every query carries the account id AND the owner's user id, so a post of
// another account or installation is a 404, never a leak. Nothing here publishes.

import type { Db } from "./db"

export const POST_STATUSES = ["draft", "approved", "scheduled", "published", "failed", "publishing"] as const
export type PostStatus = (typeof POST_STATUSES)[number]
export const POST_TYPES = ["image", "video", "reel", "carousel", "text"] as const

export type PostRow = {
  id: string
  ig_account_id: string
  type: string
  media_urls: string[]
  caption: string
  hashtags: string
  first_comment: string | null
  status: PostStatus
  scheduled_at: Date | null
  approved_by: string | null
  approved_at: Date | null
  attempts: number
  container_id: string | null
  updated_at: Date
  error: string | null
  media_id: string | null
  permalink: string | null
  published_at: Date | null
  created_by: string
  created_at: Date
  group_id: string | null
}

export type PostView = ReturnType<typeof postView>

const iso = (d: Date | null) => (d ? d.toISOString() : null)

/** What the API and the page show. No tokens, no Meta container ids. */
export function postView(r: PostRow) {
  return {
    id: r.id,
    accountId: r.ig_account_id,
    type: r.type,
    mediaUrls: r.media_urls,
    caption: r.caption,
    hashtags: r.hashtags,
    firstComment: r.first_comment,
    status: r.status,
    scheduledAt: iso(r.scheduled_at),
    approvedBy: r.approved_by,
    approvedAt: iso(r.approved_at),
    attempts: r.attempts,
    error: r.error,
    mediaId: r.media_id,
    permalink: r.permalink,
    publishedAt: iso(r.published_at),
    createdBy: r.created_by,
    groupId: r.group_id,
    createdAt: r.created_at.toISOString(),
  }
}

/** The caption as it appears on the feed: caption, then hashtags. Only what the owner wrote. */
export function previewCaption(p: { caption: string; hashtags: string }): string {
  return [p.caption.trim(), p.hashtags.trim()].filter(Boolean).join("\n\n")
}

const COLS = `id, ig_account_id, type, media_urls, caption, hashtags, first_comment, status, scheduled_at, approved_by, approved_at,
  attempts, container_id, updated_at, error, media_id, permalink, published_at, created_by, created_at, group_id`

export type PostCursor = { t: string; id: string }
export const encodeCursor = (c: PostCursor) => Buffer.from(JSON.stringify(c)).toString("base64url")
export function decodeCursor(raw: string): PostCursor | null {
  try {
    const c = JSON.parse(Buffer.from(raw, "base64url").toString())
    return typeof c?.t === "string" && !Number.isNaN(Date.parse(c.t)) && typeof c?.id === "string" && /^[0-9a-f-]{36}$/i.test(c.id) ? c : null
  } catch {
    return null
  }
}

/** Posts of one account, newest first. status can be one status or a comma list. */
export async function listPosts(
  db: Db,
  userId: string,
  accountId: string,
  o: { statuses?: PostStatus[]; limit: number; cursor?: PostCursor },
): Promise<{ posts: PostRow[]; next: string | null }> {
  const params: unknown[] = [userId, accountId]
  let where = `user_id = $1 and ig_account_id = $2`
  if (o.statuses?.length) {
    params.push(o.statuses)
    where += ` and status = any($${params.length}::text[])`
  }
  if (o.cursor) {
    params.push(o.cursor.t, o.cursor.id)
    where += ` and (created_at, id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`
  }
  params.push(o.limit + 1)
  const rows = await db.query<PostRow>(`select ${COLS} from social_posts where ${where} order by created_at desc, id desc limit $${params.length}`, params)
  const page = rows.slice(0, o.limit)
  const last = page[page.length - 1]
  return { posts: page, next: rows.length > o.limit && last ? encodeCursor({ t: last.created_at.toISOString(), id: last.id }) : null }
}

/** One post, only if it belongs to this account of this owner. */
export async function getPost(db: Db, userId: string, accountId: string, postId: string): Promise<PostRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(postId)) return null
  const [r] = await db.query<PostRow>(`select ${COLS} from social_posts where id = $1 and user_id = $2 and ig_account_id = $3`, [postId, userId, accountId])
  return r ?? null
}

/** The other destinations of the same draft (same owner only): where it goes, its own status and its own error. */
export async function listSiblings(db: Db, userId: string, p: Pick<PostRow, "id" | "group_id">) {
  if (!p.group_id) return []
  const rows = await db.query<{ id: string; ig_account_id: string; status: PostStatus; error: string | null; permalink: string | null; platform: string; username: string }>(
    `select s.id, s.ig_account_id, s.status, s.error, s.permalink, case when a.platform = 'instagram_fb' then 'instagram' else a.platform end platform, a.username
     from social_posts s join ig_accounts a on a.id = s.ig_account_id
     where s.group_id = $1 and s.user_id = $2 and s.id <> $3 order by s.created_at, s.id`,
    [p.group_id, userId, p.id],
  )
  return rows.map((r) => ({ postId: r.id, accountId: r.ig_account_id, platform: r.platform, username: r.username, status: r.status, error: r.error, permalink: r.permalink }))
}

export type AttemptRow = { ok: boolean; error: string | null; created_at: Date }
export async function listAttempts(db: Db, postId: string): Promise<{ ok: boolean; error: string | null; at: string }[]> {
  const rows = await db.query<AttemptRow>(`select ok, error, created_at from social_post_attempts where post_id = $1 order by created_at`, [postId])
  return rows.map((a) => ({ ok: a.ok, error: a.error, at: a.created_at.toISOString() }))
}
