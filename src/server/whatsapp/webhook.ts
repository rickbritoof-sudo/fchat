// From a WhatsApp Cloud API webhook body to whatsapp_events rows.
// Docs: entry[].changes[] with field "messages"; value has metadata.phone_number_id,
// contacts[], messages[] (customer messages) and statuses[] (delivery of ours).

import type { Db } from "../db"

export type WaItem = {
  dedupe_key: string
  waba_id: string
  phone_number_id: string
  kind: "message" | "status"
  wa_id: string | null
  payload: unknown
}

type Value = {
  messaging_product?: string
  metadata?: { phone_number_id?: string; display_phone_number?: string }
  contacts?: { wa_id?: string; profile?: { name?: string } }[]
  messages?: { id?: string; from?: string; type?: string }[]
  statuses?: { id?: string; status?: string; recipient_id?: string }[]
}

export function isWhatsAppBody(body: unknown): boolean {
  return (body as { object?: unknown })?.object === "whatsapp_business_account"
}

export function toWaItems(body: unknown): WaItem[] {
  if (!isWhatsAppBody(body)) return []
  const entries = ((body as { entry?: { id?: string; changes?: { field?: string; value?: Value }[] }[] }).entry ?? [])
  const items: WaItem[] = []
  for (const e of entries) {
    const waba = String(e.id ?? "")
    for (const c of e.changes ?? []) {
      const v = c.value
      const phone = String(v?.metadata?.phone_number_id ?? "")
      if (c.field !== "messages" || !v || !phone) continue
      const names = new Map((v.contacts ?? []).map((x) => [String(x.wa_id ?? ""), x.profile?.name]))
      for (const m of v.messages ?? []) {
        if (!m.id) continue
        const from = String(m.from ?? "")
        items.push({
          dedupe_key: `msg:${m.id}`,
          waba_id: waba,
          phone_number_id: phone,
          kind: "message",
          wa_id: from || null,
          payload: { ...m, profile_name: names.get(from) ?? null, display_phone_number: v.metadata?.display_phone_number ?? null },
        })
      }
      for (const s of v.statuses ?? []) {
        if (!s.id || !s.status) continue
        items.push({
          dedupe_key: `status:${s.id}:${s.status}`,
          waba_id: waba,
          phone_number_id: phone,
          kind: "status",
          wa_id: s.recipient_id ? String(s.recipient_id) : null,
          payload: s,
        })
      }
    }
  }
  return items
}

/** Stores the events; returns how many were new (Meta retries are ignored). */
export async function storeWaEvents(db: Db, items: WaItem[]): Promise<number> {
  let inserted = 0
  for (const i of items) {
    const rows = await db.query(
      `insert into whatsapp_events (dedupe_key, waba_id, phone_number_id, kind, wa_id, payload)
       values ($1, $2, $3, $4, $5, $6) on conflict (dedupe_key) do nothing returning id`,
      [i.dedupe_key, i.waba_id, i.phone_number_id, i.kind, i.wa_id, JSON.stringify(i.payload)],
    )
    inserted += rows.length
  }
  return inserted
}
