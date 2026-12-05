// Coordinator API: the state of a conversation, the same switches the inbox has on screen.
//
//   POST /inbox/{contactId}/state
//     { read?: true, status?: "open"|"closed", starred?: boolean, remindInHours?: 1..720|null,
//       aiMode?: "auto"|"human", confirmedByOwner? }
//
// Only handing a conversation back to the AI ("auto") needs { confirmedByOwner: true }: the AI
// starts answering a person again. Everything else only moves the team's own organisation of
// the inbox and can be undone with the same call. Every change is audited.

import type { Db } from "./db"
import { audit, fail, needsOwner, object, type Actor, type Res } from "./coordinator-agents"

const UUID = /^[0-9a-f-]{36}$/i
const ALLOWED = ["read", "status", "starred", "remindInHours", "aiMode", "confirmedByOwner"]

type State = { unread_count: number; inbox_status: string; starred: boolean; remind_at: Date | null; ai_mode: string }
const view = (r: State) => ({ unread: r.unread_count, status: r.inbox_status, starred: r.starred, remindAt: r.remind_at, aiMode: r.ai_mode })

export async function inboxStateApi(db: Db, a: Actor, rawId: string, raw: unknown): Promise<Res> {
  if (!UUID.test(rawId)) return fail(404, "not_found", "contact not found")
  const [c] = await db.query<State & { id: string; user_id: string; account_id: string }>(
    `select c.id, acc.user_id, acc.id account_id, c.unread_count, c.inbox_status, c.starred, c.remind_at, c.ai_mode
     from contacts c join ig_accounts acc on acc.id = c.ig_account_id where c.id = $1`,
    [rawId],
  )
  if (!c) return fail(404, "not_found", "contact not found")
  if (c.user_id !== a.userId) return fail(403, "forbidden", "that contact does not belong to this installation's owner")
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  for (const k of Object.keys(b)) if (!ALLOWED.includes(k)) return fail(422, "validation", `unknown field ${k}; allowed: ${ALLOWED.join(", ")}`)
  const sets: string[] = []
  const params: unknown[] = [c.id]
  const add = (col: string, v: unknown) => {
    params.push(v)
    sets.push(`${col} = $${params.length}`)
  }
  if (b.read !== undefined) {
    if (b.read !== true) return fail(422, "validation", "read can only be true (mark as read)")
    sets.push(`unread_count = 0`)
  }
  if (b.status !== undefined) {
    if (b.status !== "open" && b.status !== "closed") return fail(422, "validation", "status must be open or closed")
    add("inbox_status", b.status)
  }
  if (b.starred !== undefined) {
    if (typeof b.starred !== "boolean") return fail(422, "validation", "starred must be true or false")
    add("starred", b.starred)
  }
  if (b.remindInHours !== undefined) {
    const h = b.remindInHours
    if (h === null) sets.push(`remind_at = null`)
    else if (typeof h !== "number" || !Number.isFinite(h) || h < 1 || h > 720) return fail(422, "validation", "remindInHours must be 1 to 720, or null to remove the reminder")
    else add("remind_at", new Date(Date.now() + Math.round(h) * 3600_000))
  }
  if (b.aiMode !== undefined) {
    if (b.aiMode !== "auto" && b.aiMode !== "human") return fail(422, "validation", "aiMode must be auto or human")
    if (b.aiMode === "auto") {
      if (b.confirmedByOwner !== true) return needsOwner(["giving the conversation back to the AI"])
      sets.push(`ai_mode = 'auto'`, `ai_handoff_reason = null`, `ai_handoff_at = null`)
    } else sets.push(`ai_mode = 'human'`, `ai_handoff_reason = null`, `ai_handoff_at = now()`)
  }
  if (!sets.length) return fail(422, "validation", "nothing to change")
  await db.query(`update contacts set ${sets.join(", ")} where id = $1`, params)
  const [after] = await db.query<State>(`select unread_count, inbox_status, starred, remind_at, ai_mode from contacts where id = $1`, [c.id])
  await audit(db, a, { action: "inbox.state", targetType: "contact", targetId: c.id, before: view(c), after: view(after), confirmed: b.confirmedByOwner === true })
  return { status: 200, body: { ok: true, contactId: c.id, accountId: c.account_id, state: view(after) } }
}
