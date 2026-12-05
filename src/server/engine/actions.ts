// The "Actions" step of a flow: tag, set a field, move the card. Plain database writes,
// always inside the account of the run (another account's tags, fields and funnel are never touched).
// An action that cannot be done (field gone, stage gone, value not in the list) is skipped:
// a conversation must not stop because the owner renamed a tag.

import type { Db } from "../db"
import { matchOption, tagName } from "../ai/contact-data"
import { ensureDeal, ensurePipeline, moveDeal } from "../crm"
import type { FlowAction } from "./graph"

export async function runActions(db: Db, account: { id: string }, contactId: string, items: FlowAction[]): Promise<string[]> {
  const done: string[] = []
  for (const a of items) {
    try {
      if (await runOne(db, account.id, contactId, a)) done.push(a.kind)
    } catch {
      // skipped, see above
    }
  }
  return done
}

async function runOne(db: Db, accountId: string, contactId: string, a: FlowAction): Promise<boolean> {
  if (a.kind === "add_tag") {
    const name = tagName(a.tag)
    if (!name) return false
    await db.query(`insert into tags (ig_account_id, name) values ($1, $2) on conflict do nothing`, [accountId, name])
    const [t] = await db.query<{ id: string }>(`select id from tags where ig_account_id = $1 and name = $2`, [accountId, name])
    if (!t) return false
    // a flow tags on purpose: it also undoes an earlier removal by a person
    await db.query(`delete from contact_tags_removed where contact_id = $1 and tag_name = $2`, [contactId, name])
    await db.query(`insert into contact_tags (contact_id, tag_id, by_ai) values ($1, $2, false) on conflict do nothing`, [contactId, t.id])
    return true
  }
  if (a.kind === "remove_tag") {
    const name = tagName(a.tag)
    if (!name) return false
    await db.query(`delete from contact_tags ct using tags t where ct.tag_id = t.id and t.ig_account_id = $1 and t.name = $2 and ct.contact_id = $3`, [accountId, name, contactId])
    return true
  }
  if (a.kind === "set_field") {
    const [f] = await db.query<{ id: string; type: string; options: string[] | null }>(`select id, type, options from custom_fields where ig_account_id = $1 and key = $2`, [
      accountId,
      a.field,
    ])
    if (!f) return false
    let value = a.value.replace(/\s+/g, " ").trim().slice(0, 200)
    if (!value) return false
    if (f.type === "choice") {
      const o = matchOption(f.options, value)
      if (!o) return false
      value = o
    }
    await db.query(
      `insert into contact_field_values (contact_id, field_id, value, by_ai) values ($1, $2, $3, false)
       on conflict (contact_id, field_id) do update set value = excluded.value, by_ai = false, updated_at = now()`,
      [contactId, f.id, value],
    )
    return true
  }
  // move_stage: the card is created if the contact has none; "lost" needs a reason, so it is never done here
  await ensureDeal(db, contactId)
  const pipeline = await ensurePipeline(db, accountId)
  const stage = pipeline.stages.find((s) => s.name.toLowerCase() === a.stage.trim().toLowerCase() && s.kind !== "lost")
  const [deal] = await db.query<{ id: string }>(`select id from crm_deals where contact_id = $1 order by (status = 'open') desc, updated_at desc limit 1`, [contactId])
  if (!stage || !deal) return false
  const r = await moveDeal(db, { dealId: deal.id, accountIds: [accountId], stageId: stage.id, actor: { by: "system" } })
  return r.ok
}
