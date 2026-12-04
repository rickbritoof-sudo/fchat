// API keys of the Coordinator API, created in the dashboard. Only the SHA-256 hash is
// stored (the keys are 256 random bits, so a fast hash is enough); the value is shown once.

import { createHash, randomBytes } from "node:crypto"
import type { Db } from "./db"

export type KeyScope = "read" | "write"
export const KEY_PREFIX = "pcc_"
export const MAX_ACTIVE_KEYS = 20
export const MAX_KEY_NAME = 60

export type CoordinatorKey = { id: string; name: string; hint: string; scope: KeyScope; createdAt: Date; lastUsedAt: Date | null }

const hashKey = (raw: string) => createHash("sha256").update(raw).digest("hex")

/** Creates a key and returns its value, the only time it exists in clear. */
export async function createKey(
  db: Db,
  userId: string,
  input: { name: string; scope: KeyScope },
): Promise<{ ok: true; value: string; key: CoordinatorKey } | { ok: false; error: "name" | "scope" | "limit" }> {
  const name = input.name.trim().slice(0, MAX_KEY_NAME)
  if (!name) return { ok: false, error: "name" }
  if (input.scope !== "read" && input.scope !== "write") return { ok: false, error: "scope" }
  const [n] = await db.query<{ n: number }>(`select count(*)::int n from coordinator_keys where user_id = $1 and revoked_at is null`, [userId])
  if ((n?.n ?? 0) >= MAX_ACTIVE_KEYS) return { ok: false, error: "limit" }
  const value = KEY_PREFIX + randomBytes(32).toString("base64url")
  const [row] = await db.query<{ id: string; created_at: Date }>(
    `insert into coordinator_keys (user_id, name, key_hash, hint, scope) values ($1, $2, $3, $4, $5) returning id, created_at`,
    [userId, name, hashKey(value), value.slice(-4), input.scope],
  )
  return { ok: true, value, key: { id: row.id, name, hint: value.slice(-4), scope: input.scope, createdAt: row.created_at, lastUsedAt: null } }
}

export async function listKeys(db: Db, userId: string): Promise<CoordinatorKey[]> {
  const rows = await db.query<{ id: string; name: string; hint: string; scope: KeyScope; created_at: Date; last_used_at: Date | null }>(
    `select id, name, hint, scope, created_at, last_used_at from coordinator_keys
     where user_id = $1 and revoked_at is null order by created_at desc`,
    [userId],
  )
  return rows.map((r) => ({ id: r.id, name: r.name, hint: r.hint, scope: r.scope, createdAt: r.created_at, lastUsedAt: r.last_used_at }))
}

/** Revokes one key; the others are untouched. False if it was not an active key of this owner. */
export async function revokeKey(db: Db, userId: string, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false
  const rows = await db.query(`update coordinator_keys set revoked_at = now() where id = $1 and user_id = $2 and revoked_at is null returning id`, [id, userId])
  return rows.length > 0
}

export async function hasActiveKeys(db: Db): Promise<boolean> {
  return (await db.query(`select 1 from coordinator_keys where revoked_at is null limit 1`)).length > 0
}

/** The scope of an active key, or null if the value is not one. Marks it as used (at most once a minute). */
export async function checkKey(db: Db, raw: string): Promise<KeyScope | null> {
  return (await findKey(db, raw))?.scope ?? null
}

/** The active key behind a value (id, name and scope), for the audit log; null if none. */
export async function findKey(db: Db, raw: string): Promise<{ id: string; name: string; scope: KeyScope } | null> {
  if (!raw.startsWith(KEY_PREFIX) || raw.length > 200) return null
  const [row] = await db.query<{ id: string; name: string; scope: KeyScope }>(
    `select id, name, scope from coordinator_keys where key_hash = $1 and revoked_at is null`,
    [hashKey(raw)],
  )
  if (!row) return null
  await db.query(`update coordinator_keys set last_used_at = now() where id = $1 and (last_used_at is null or last_used_at < now() - interval '1 minute')`, [row.id])
  return row
}
