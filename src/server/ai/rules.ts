// When the AI must hand the conversation to a person. Two layers:
//   1. fixed rules on the patient's message, checked BEFORE calling the model
//      (cheap, predictable, work even if the model misbehaves);
//   2. the model itself, which starts its answer with [HUMANO] when the knowledge base
//      does not cover the question (see prompt.ts).
// Words are compared without accents or case, by word prefix: "doendo" matches "doend".

import { normalizeKeyword } from "@/lib/keywords"

export type HandoffReason = "asked_human" | "urgent" | "complaint" | "discount" | "unknown" | "too_many" | "error" | "audio"

/** Word stems per reason. A stem matches the start of any word in the message. */
const RULES: { reason: Exclude<HandoffReason, "unknown" | "too_many" | "error" | "audio">; stems: string[]; phrases?: string[] }[] = [
  {
    reason: "urgent",
    stems: ["urgen", "emergen", "sangr", "incha", "abcess", "febre", "quebrei", "quebrou", "fratur", "trauma", "acidente", "socorro", "insuport"],
    phrases: ["muita dor", "dor forte", "com dor", "dor de dente", "estou com dor", "to com dor", "doendo muito", "nao para de doer", "dente caiu", "caiu o dente"],
  },
  {
    reason: "asked_human",
    stems: ["atendent", "humano", "recepcion", "secretari"],
    phrases: ["falar com alguem", "falar com uma pessoa", "falar com a doutora", "falar com o doutor", "falar com a dra", "falar com o dr", "pessoa de verdade", "me liga", "me ligue", "ligar pra mim", "ligar para mim"],
  },
  {
    reason: "complaint",
    stems: ["reclam", "procon", "pessim", "absurd", "decepcion", "insatisfeit", "processar", "reembols", "estorno", "cancelar", "cancelament"],
    phrases: ["nao gostei", "muito ruim", "pior clinica", "pior atendimento", "deu errado", "ficou ruim", "quero meu dinheiro"],
  },
  {
    reason: "discount",
    stems: ["descont", "pechinch", "abatimento", "negociar", "negociacao"],
    phrases: ["mais barato", "fazer por menos", "baixar o preco", "melhor preco", "da pra fazer por", "consegue fazer por"],
  },
]

/** The first fixed rule the message breaks, or null. */
export function detectHandoff(text: string): HandoffReason | null {
  const norm = normalizeKeyword(text)
  if (!norm) return null
  const words = norm.split(" ")
  const padded = ` ${norm} `
  for (const r of RULES) {
    if (r.phrases?.some((p) => padded.includes(` ${p} `))) return r.reason
    if (r.stems.some((s) => words.some((w) => w.startsWith(s)))) return r.reason
  }
  return null
}

export const HANDOFF_MARKER = "[HUMANO]"

/** Splits the model's answer: the text for the patient and whether it asked for a person. */
export function parseModelAnswer(raw: string): { text: string; handoff: boolean } {
  const trimmed = raw.trim()
  const i = trimmed.toUpperCase().indexOf(HANDOFF_MARKER)
  if (i === -1) return { text: trimmed, handoff: false }
  const text = (trimmed.slice(0, i) + trimmed.slice(i + HANDOFF_MARKER.length)).replace(/\s+\n/g, "\n").trim()
  return { text, handoff: true }
}
