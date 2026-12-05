// Saved filters of the Contacts list. They hold only the filter, never a list of people:
// opening one runs the filter again, so it is always current.

import type { Db } from "./db"
import { isSourceChannel } from "./contact-origin"

export type SegmentFilter = { q?: string; tag?: string; source?: string; email?: boolean; optIn?: boolean }
export type Segment = { id: string; name: string; filter: SegmentFilter }

export const MAX_SEGMENTS = 20

export function cleanFilter(raw: unknown): SegmentFilter {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>
  const out: SegmentFilter = {}
  if (typeof r.q === "string" && r.q.trim()) out.q = r.q.trim().slice(0, 60)
  if (typeof r.tag === "string" && r.tag.trim()) out.tag = r.tag.trim().slice(0, 40)
  if (typeof r.source === "string" && isSourceChannel(r.source)) out.source = r.source
  if (r.email === true) out.email = true
  if (r.optIn === true) out.optIn = true
  return out
}

export const isEmptyFilter = (f: SegmentFilter) => !f.q && !f.tag && !f.source && !f.email && !f.optIn

export async function listSegments(db: Db, userId: string): Promise<Segment[]> {
  return db.query<Segment>(`select id, name, filter from contact_segments where user_id = $1 order by created_at`, [userId])
}

export async function createSegment(db: Db, userId: string, name: string, filter: SegmentFilter): Promise<"ok" | "bad_name" | "empty" | "too_many" | "exists"> {
  const n = name.replace(/\s+/g, " ").trim().slice(0, 40)
  if (!n) return "bad_name"
  const f = cleanFilter(filter)
  if (isEmptyFilter(f)) return "empty"
  const rows = await db.query<{ name: string }>(`select name from contact_segments where user_id = $1`, [userId])
  if (rows.length >= MAX_SEGMENTS) return "too_many"
  if (rows.some((r) => r.name.toLowerCase() === n.toLowerCase())) return "exists"
  await db.query(`insert into contact_segments (user_id, name, filter) values ($1, $2, $3)`, [userId, n, JSON.stringify(f)])
  return "ok"
}

export async function deleteSegment(db: Db, userId: string, id: string) {
  await db.query(`delete from contact_segments where id = $1 and user_id = $2`, [id, userId])
}

export const sameFilter = (a: SegmentFilter, b: SegmentFilter) => (a.q ?? "") === (b.q ?? "") && (a.tag ?? "") === (b.tag ?? "") && (a.source ?? "") === (b.source ?? "") && !!a.email === !!b.email && !!a.optIn === !!b.optIn
