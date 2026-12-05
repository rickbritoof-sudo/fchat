// The AI fills the contact as it talks: in the same call that writes the answer, the model
// adds a hidden line "[DADOS] {json}" with what the person said (name, phone, interest...),
// tags such as "aluna toxina" and a one-sentence summary for the team. No extra call to
// the model, so it fits the free plan's daily limit.
//
// Guards against invented data: a phone or e-mail is saved only if it appears in what the
// person wrote, a name only if the person wrote it; nothing a person typed in the dashboard
// is overwritten, and a tag a person removed is not added again.

import type { Db } from "../db"
import { normalizeKeyword } from "@/lib/keywords"

export const DATA_MARKER = "[DADOS]"
export const WHATSAPP_MARKER = "[WHATSAPP]"

export type ContactData = {
  /** field key → value */
  fields: Record<string, string>
  tags: string[]
  summary: string
}

export type FieldDef = { key: string; label: string; type: string; options?: string[] | null }

/** Fields every account starts with. The team can add, rename or delete fields. */
export const DEFAULT_FIELDS: FieldDef[] = [
  { key: "nome", label: "Nome", type: "text" },
  { key: "telefone", label: "Telefone", type: "text" },
  { key: "interesse", label: "Interesse (curso ou procedimento)", type: "text" },
]

export const MAX_FIELD_VALUE = 200
export const MAX_TAG = 40
/** New tags the AI may put on a contact in one answer. */
export const MAX_TAGS_PER_TURN = 3
/** Above this many tags in an account the AI only reuses existing ones. */
export const MAX_TAGS_PER_ACCOUNT = 200
export const MAX_SUMMARY = 300

export const EMPTY_DATA: ContactData = { fields: {}, tags: [], summary: "" }

/** Splits the hidden data line out of the model's answer. Whatever comes after the marker never reaches the patient. */
export function extractData(raw: string): { text: string; data: ContactData | null } {
  const i = raw.toUpperCase().indexOf(DATA_MARKER)
  if (i === -1) return { text: raw, data: null }
  const text = raw.slice(0, i).trim()
  const rest = raw.slice(i + DATA_MARKER.length)
  const start = rest.indexOf("{")
  const end = rest.lastIndexOf("}")
  if (start === -1 || end <= start) return { text, data: null }
  try {
    return { text, data: normalizeData(JSON.parse(rest.slice(start, end + 1))) }
  } catch {
    return { text, data: null }
  }
}

/** Splits the WhatsApp marker out of the text. */
export function extractWhatsapp(raw: string): { text: string; whatsapp: boolean } {
  const i = raw.toUpperCase().indexOf(WHATSAPP_MARKER)
  if (i === -1) return { text: raw, whatsapp: false }
  return { text: (raw.slice(0, i) + raw.slice(i + WHATSAPP_MARKER.length)).replace(/[ \t]+\n/g, "\n").trim(), whatsapp: true }
}

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim() : "")

/** Accepts the shapes free models tend to write: {campos, etiquetas, resumo} or flat keys. */
export function normalizeData(json: unknown): ContactData {
  const o = (json && typeof json === "object" ? json : {}) as Record<string, unknown>
  const rawFields = (o.campos ?? o.fields ?? null) as Record<string, unknown> | null
  const flat = rawFields && typeof rawFields === "object" ? rawFields : o
  const fields: Record<string, string> = {}
  for (const [k, v] of Object.entries(flat)) {
    if (["campos", "fields", "etiquetas", "tags", "resumo", "summary"].includes(k)) continue
    const key = fieldKey(k)
    const value = str(v)
    if (key && value && !/^(null|n\/?a|nao informado|não informado|desconhecido|-)$/i.test(value)) fields[key] = value.slice(0, MAX_FIELD_VALUE)
  }
  const rawTags = o.etiquetas ?? o.tags
  const tags = (Array.isArray(rawTags) ? rawTags : typeof rawTags === "string" ? rawTags.split(",") : [])
    .map((t) => tagName(str(t)))
    .filter(Boolean)
  return { fields, tags: [...new Set(tags)], summary: str(o.resumo ?? o.summary).slice(0, MAX_SUMMARY) }
}

/** "Telefone " → "telefone"; keys follow the custom_fields rule. */
export function fieldKey(k: string): string {
  const n = normalizeKeyword(k).replace(/\s+/g, "_")
  return /^[a-z][a-z0-9_]{0,39}$/.test(n) ? n : ""
}

/** Tags are short, lowercase and without symbols: "Aluna Toxina!" → "aluna toxina". */
export function tagName(t: string): string {
  return t
    .toLowerCase()
    .replace(/[^\p{Letter}\p{Number}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_TAG)
    .trim()
}

const digits = (s: string) => s.replace(/\D/g, "")
const isPhoneKey = (k: string) => /telefone|celular|whats|phone|fone|contato/.test(k)
const isPhoneField = (f: { key: string; type: string }) => f.type === "phone" || isPhoneKey(f.key)

/** The option a value matches (ignoring case and accents), or null. */
export function matchOption(options: string[] | null | undefined, value: string): string | null {
  const v = normalizeKeyword(value)
  return (options ?? []).find((o) => normalizeKeyword(o) === v) ?? null
}

/** Whether the value can be trusted, given what the person wrote. */
export function plausible(field: FieldDef, value: string, inbound: string): boolean {
  const said = normalizeKeyword(inbound)
  if (isPhoneField(field)) {
    const d = digits(value)
    return d.length >= 8 && d.length <= 15 && digits(inbound).includes(d.slice(-8))
  }
  if (field.type === "email" || field.key === "email") {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) && inbound.toLowerCase().includes(value.toLowerCase())
  }
  if (field.type === "choice") return matchOption(field.options, value) !== null
  if (field.type === "number") return /^-?\d+([.,]\d+)?$/.test(value)
  if (field.key === "nome") {
    const first = normalizeKeyword(value).split(" ")[0]
    return !!first && ` ${said} `.includes(` ${first} `)
  }
  return true
}

/** The account's fields, creating the default ones the first time. */
export async function accountFields(db: Db, accountId: string): Promise<FieldDef[]> {
  let rows = await db.query<FieldDef>(`select key, label, type, options from custom_fields where ig_account_id = $1 order by created_at, key`, [accountId])
  if (!rows.length) {
    await seedDefaultFields(db, accountId)
    rows = await db.query<FieldDef>(`select key, label, type, options from custom_fields where ig_account_id = $1 order by created_at, key`, [accountId])
  }
  return rows
}

export async function seedDefaultFields(db: Db, accountId: string) {
  for (const f of DEFAULT_FIELDS) {
    await db.query(`insert into custom_fields (ig_account_id, key, label, type) values ($1, $2, $3, $4) on conflict do nothing`, [
      accountId,
      f.key,
      f.label,
      f.type,
    ])
  }
}

export type ContactState = {
  fields: (FieldDef & { value: string | null; byAi: boolean })[]
  tags: { name: string; byAi: boolean; color: string | null }[]
  summary: string | null
  /** All tag names of the account, so the AI reuses them. */
  accountTags: string[]
}

export async function contactState(db: Db, contactId: string, accountId: string): Promise<ContactState> {
  const defs = await accountFields(db, accountId)
  const [values, tags, accTags, [c]] = await Promise.all([
    db.query<{ key: string; value: string; by_ai: boolean }>(
      `select f.key, v.value, v.by_ai from contact_field_values v join custom_fields f on f.id = v.field_id where v.contact_id = $1`,
      [contactId],
    ),
    db.query<{ name: string; by_ai: boolean; color: string | null }>(
      `select t.name, ct.by_ai, t.color from contact_tags ct join tags t on t.id = ct.tag_id where ct.contact_id = $1 order by ct.created_at`,
      [contactId],
    ),
    db.query<{ name: string }>(
      `select t.name from tags t left join contact_tags ct on ct.tag_id = t.id where t.ig_account_id = $1
       group by t.id, t.name order by count(ct.contact_id) desc, t.name limit 60`,
      [accountId],
    ),
    db.query<{ ai_summary: string | null }>(`select ai_summary from contacts where id = $1`, [contactId]),
  ])
  const byKey = new Map(values.map((v) => [v.key, v]))
  return {
    fields: defs.map((d) => ({ ...d, value: byKey.get(d.key)?.value ?? null, byAi: byKey.get(d.key)?.by_ai ?? false })),
    tags: tags.map((t) => ({ name: t.name, byAi: t.by_ai, color: t.color })),
    summary: c?.ai_summary ?? null,
    accountTags: accTags.map((t) => t.name),
  }
}

/** Saves what the AI found. Returns what was actually written. */
export async function applyContactData(
  db: Db,
  contact: { id: string; accountId: string },
  data: ContactData,
  inbound: string,
): Promise<{ fields: string[]; tags: string[] }> {
  const written = { fields: [] as string[], tags: [] as string[] }
  const defs = await db.query<FieldDef & { id: string }>(`select id, key, label, type, options from custom_fields where ig_account_id = $1`, [contact.accountId])
  for (const def of defs) {
    const value = data.fields[def.key]
    if (!value || !plausible(def, value, inbound)) continue
    const clean = isPhoneField(def) ? value.replace(/[^\d+()\s-]/g, "").trim() : def.type === "choice" ? (matchOption(def.options, value) ?? value) : value
    // inserts, or updates only a value the AI itself wrote before
    const r = await db.query(
      `insert into contact_field_values (contact_id, field_id, value, by_ai) values ($1, $2, $3, true)
       on conflict (contact_id, field_id) do update set value = excluded.value, updated_at = now()
       where contact_field_values.by_ai and contact_field_values.value <> excluded.value
       returning 1`,
      [contact.id, def.id, clean],
    )
    if (r.length) written.fields.push(def.key)
  }

  if (data.tags.length) {
    const removed = new Set(
      (await db.query<{ tag_name: string }>(`select tag_name from contact_tags_removed where contact_id = $1`, [contact.id])).map((r) => r.tag_name),
    )
    const [{ n }] = await db.query<{ n: number }>(`select count(*)::int n from tags where ig_account_id = $1`, [contact.accountId])
    let room = MAX_TAGS_PER_ACCOUNT - n
    for (const name of data.tags.slice(0, MAX_TAGS_PER_TURN)) {
      if (removed.has(name)) continue
      let [tag] = await db.query<{ id: string }>(`select id from tags where ig_account_id = $1 and name = $2`, [contact.accountId, name])
      if (!tag) {
        if (room <= 0) continue
        ;[tag] = await db.query<{ id: string }>(
          `insert into tags (ig_account_id, name) values ($1, $2) on conflict (ig_account_id, name) do update set name = excluded.name returning id`,
          [contact.accountId, name],
        )
        room--
      }
      const r = await db.query(`insert into contact_tags (contact_id, tag_id, by_ai) values ($1, $2, true) on conflict do nothing returning 1`, [
        contact.id,
        tag.id,
      ])
      if (r.length) written.tags.push(name)
    }
  }

  if (data.summary) {
    await db.query(`update contacts set ai_summary = $2, ai_summary_at = now() where id = $1`, [contact.id, data.summary])
  }
  return written
}

// ─── WhatsApp ────────────────────────────────────────────────────────────

export const DEFAULT_WHATSAPP_BUTTON = "Chamar no WhatsApp"

/** "+55 (11) 99999-9999" → "5511999999999". Valid: 10 to 15 digits. */
export function cleanWhatsappNumber(n: string): string {
  return digits(n)
}
export const validWhatsappNumber = (n: string) => /^\d{10,15}$/.test(n)

/**
 * The message the person sends to the clinic when tapping the button: it carries a
 * summary for the receptionist. A custom template may use {nome} {interesse} {resumo} {telefone}.
 */
export function whatsappMessage(
  template: string,
  v: { nome?: string | null; interesse?: string | null; resumo?: string | null; telefone?: string | null; canal?: string },
): string {
  const canal = v.canal ?? "Instagram"
  const t = template.trim()
  let out: string
  if (t) {
    out = t
      .replace(/\{nome\}/gi, v.nome ?? "")
      .replace(/\{interesse\}/gi, v.interesse ?? "")
      .replace(/\{resumo\}/gi, v.resumo ?? "")
      .replace(/\{telefone\}/gi, v.telefone ?? "")
      .replace(/\{canal\}/gi, canal)
  } else {
    out = [
      `Olá! Vim pelo ${canal}.`,
      v.nome ? `Meu nome é ${v.nome}.` : "",
      v.interesse ? `Tenho interesse em: ${v.interesse}.` : "",
      v.resumo ? v.resumo : "",
    ]
      .filter(Boolean)
      .join(" ")
  }
  return out
    .replace(/[ \t]+/g, " ")
    .replace(/ ([.,!?])/g, "$1")
    .replace(/\.{2,}/g, ".")
    .trim()
    .slice(0, 600)
}

export function whatsappLink(number: string, message: string): string {
  return `https://wa.me/${cleanWhatsappNumber(number)}?text=${encodeURIComponent(message)}`
}
