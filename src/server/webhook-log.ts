// A short, secret-free record of each webhook POST, for diagnosing deliveries.

import type { Db } from "./db"
import type { IngestItem } from "./engine/ingest"

export type SignatureResult = "ok:instagram" | "ok:facebook" | "ok:whatsapp" | "ok:threads" | "bad" | "missing" | "verify:ok" | "verify:fail"

const KEEP = 300

export async function logWebhook(
  db: Db,
  r: { signature: SignatureResult; object?: string; items?: IngestItem[]; inserted?: number; note?: string },
) {
  try {
    const items = (r.items ?? []).slice(0, 20).map((i) => ({
      field: i.field,
      ig_user_id: i.ig_user_id,
      ref: i.dedupe_key.split(":")[0], // the kind only (comment, mid, postback...), not the id
    }))
    await db.query(`insert into webhook_log (signature, object, items, inserted, note) values ($1, $2, $3, $4, $5)`, [
      r.signature,
      r.object ?? null,
      JSON.stringify(items),
      r.inserted ?? 0,
      r.note ?? null,
    ])
    await db.query(`delete from webhook_log where id < (select coalesce(max(id), 0) - $1 from webhook_log)`, [KEEP])
  } catch {
    // the log never breaks the delivery
  }
}
