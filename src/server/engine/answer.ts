// Reads the person's answer to one question of a collect step, by the type of the field.
// Plain rules, no AI. Returns the value to save, or null when the answer does not fit.

import { matchOption } from "../ai/contact-data"
import { isValidUrl } from "@/lib/message"
import { normalizeKeyword } from "@/lib/keywords"

type Def = { type: string; options?: string[] | null }

const YES = new Set(["sim", "s", "yes", "y", "si", "claro", "isso"])
const NO = new Set(["nao", "n", "no", "nope"])

export function parseAnswer(def: Def, raw: string): string | null {
  const v = raw.replace(/\s+/g, " ").trim().slice(0, 200)
  if (!v) return null
  switch (def.type) {
    case "choice":
      return matchOption(def.options, v)
    case "email":
      return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) ? v.toLowerCase() : null
    case "number":
      return /^-?\d+([.,]\d+)?$/.test(v) ? v : null
    case "phone": {
      const d = v.replace(/\D/g, "")
      return d.length >= 8 && d.length <= 15 ? (v.startsWith("+") ? `+${d}` : d) : null
    }
    case "date":
      return /^\d{1,2}[/.-]\d{1,2}([/.-]\d{2,4})?$/.test(v) || /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null
    case "boolean": {
      const k = normalizeKeyword(v)
      return YES.has(k) ? "Sim" : NO.has(k) ? "Não" : null
    }
    case "url":
      return isValidUrl(v) ? v : null
    default:
      return v
  }
}

/** The person chose to skip an optional question. */
export function isSkip(raw: string, label: string | undefined): boolean {
  const k = normalizeKeyword(raw)
  return k === normalizeKeyword(label ?? "Pular") || ["pular", "skip", "saltar", "prefiro nao", "prefiro nao dizer"].includes(k)
}
