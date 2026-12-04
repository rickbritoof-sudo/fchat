// Lead capture: reads a person's free text answer and finds the data the flow asked for.
// Plain rules, on purpose: a phone is 10 to 13 digits, an e-mail has an @ and a domain, a
// name is what is left when it is a few words of letters. What is not clear is asked again.

import type { LeadField } from "@/lib/wizard"

export type Lead = Partial<Record<LeadField, string>>

/** The contact field where each piece of data is saved (the AI and the dashboard use the same). */
export const LEAD_FIELD_KEY: Record<LeadField, { key: string; label: string }> = {
  name: { key: "nome", label: "Nome" },
  phone: { key: "telefone", label: "Telefone" },
  email: { key: "email", label: "E-mail" },
}

const EMAIL = /[\p{Letter}\p{Number}._%+-]+@[\p{Letter}\p{Number}-]+(\.[\p{Letter}\p{Number}-]+)+/u
const PHONE = /\+?\d[\d\s().-]{8,}\d/
// words that come around the data ("meu nome é", "segue meu whats") and are never a name
const FILLER = new Set(
  "meu minha nome e é eh sou o a me chamo aqui ta tá segue seguem whats whatsapp zap wpp telefone tel celular fone numero número email e-mail my name is i'm im mi es soy llamo correo y and oi olá ola bom dia boa tarde noite".split(" "),
)

export function parseLead(text: string, fields: LeadField[]): Lead {
  const out: Lead = {}
  let rest = ` ${text} `
  const email = rest.match(EMAIL)
  if (email) {
    if (fields.includes("email")) out.email = email[0].toLowerCase()
    rest = rest.replace(email[0], " ")
  }
  const phone = rest.match(PHONE)
  if (phone) {
    const digits = phone[0].replace(/\D/g, "")
    if (digits.length >= 10 && digits.length <= 13 && fields.includes("phone")) out.phone = phone[0].trim().startsWith("+") ? `+${digits}` : digits
    rest = rest.replace(phone[0], " ")
  }
  if (fields.includes("name")) {
    const words = rest
      .replace(/[^\p{Letter}\s'-]/gu, " ")
      .split(/\s+/)
      .filter((w) => w.length > 1 && !FILLER.has(w.toLowerCase()))
    if (words.length >= 1 && words.length <= 5) {
      const name = words.map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(" ")
      if (name.length >= 2 && name.length <= 60) out.name = name
    }
  }
  return out
}
