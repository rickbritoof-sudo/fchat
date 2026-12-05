// The facts a "Condition" node can ask about a contact. Plain database reads, no AI,
// and always inside the account of the run: another account's tags or contacts never count.

import type { Db } from "../db"
import { inOfficeHours } from "../ai/schedule"
import { userTimezone } from "../ai/dm"
import { LEAD_FIELD_KEY } from "./lead"
import type { Condition } from "./graph"

export async function evaluateCondition(db: Db, c: Condition, account: { id: string; user_id?: string }, contactId: string, now = new Date()): Promise<boolean> {
  switch (c.kind) {
    case "has_field": {
      const [r] = await db.query<{ n: number }>(
        `select count(*)::int n from contact_field_values v join custom_fields f on f.id = v.field_id
         where v.contact_id = $1 and f.key = $2 and btrim(v.value) <> ''`,
        [contactId, LEAD_FIELD_KEY[c.field].key],
      )
      return r.n > 0
    }
    case "has_tag": {
      const [r] = await db.query<{ n: number }>(
        `select count(*)::int n from contact_tags ct join tags t on t.id = ct.tag_id
         where ct.contact_id = $1 and t.ig_account_id = $2 and lower(t.name) = lower($3)`,
        [contactId, account.id, c.tag.trim()],
      )
      return r.n > 0
    }
    case "origin": {
      const [r] = await db.query<{ source_channel: string | null }>(`select source_channel from contacts where id = $1 and ig_account_id = $2`, [contactId, account.id])
      return !!r?.source_channel && c.channels.includes(r.source_channel)
    }
    case "office_hours": {
      const tz = account.user_id ? await userTimezone(db, account.user_id) : "UTC"
      return inOfficeHours({ mode: "inside", days: c.days, start: c.start, end: c.end }, now, tz)
    }
  }
}
