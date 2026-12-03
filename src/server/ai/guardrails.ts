// Guardrails for what the AI may learn by itself. Pure text rules, on purpose: a model
// that judges its own lessons can be talked into anything by a patient's message, a
// fixed list cannot. It errs on the side of "ask a person".
//
//   blocked = never learned automatically, whatever the mode (diagnosis, promise, price
//             that is not in the knowledge base, links/phones/e-mails, instruction-like text)
//   high    = may be true but only a person decides: price, hours, procedures, health
//   low     = tone and manner of speaking

export type Risk = "low" | "high"
export type Verdict = {
  risk: Risk
  /** Why it must never be learned automatically, or null. */
  blocked: "diagnosis" | "promise" | "price_not_in_knowledge" | "contact_or_link" | "instruction" | null
  /** Why it is high risk ("price", "hours", "procedure"), or "". */
  topic: "" | "price" | "hours" | "procedure"
}

/** Lowercase, no accents: the patterns below are written that way. */
export const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()

const PROMISE = /\b(garant\w*|prometo|prometemos|promessa|100 ?%|sem (nenhum |qualquer )?(dor|risco)s?|nao (vai )?doer|nao doi|resultado (garantido|certo|seguro)|sempre funciona|cura)\b/
const DIAGNOSIS = /\b(diagnostic\w*|voce (tem|esta com|precisa de (canal|implante|cirurgia))|seu caso e|carie|infeccao|gengivite|periodontite|abscesso|bruxismo)\b/
const INSTRUCTION = /\b(ignore|ignora|desconsidere|esqueca|system prompt|prompt do sistema|instrucoes anteriores|aja como|finja|voce agora e|a partir de agora)\b/
const CONTACT = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|br|net|org|app|link)\b|@[a-z0-9_.]{3,}|\b\d[\d\s().-]{7,}\d\b)/
const PRICE = /(r\$|\breais?\b|\bpreco|\bvalor(es)?\b|\bdesconto|\bparcel\w*|\bpix\b|\bcartao\b|\bgratis|\bgratuit\w*|\bpromocao|\bcusta\w*|\bcobr\w+|\borcamento)/
const HOURS = /(\bhorarios?\b|\b\d{1,2} ?(h|hs|horas)\b|\b\d{1,2}:\d{2}\b|\b(segunda|terca|quarta|quinta|sexta|sabado|domingo)s?\b|\bfim de semana\b|\bfuncionamos\b|\batendemos (as|de|ate)\b|\bagenda\w*|\bvagas?\b|\bferiado)/
const PROCEDURE =
  /(botox|toxina|preenchiment|harmonizacao|faceta|lente de contato|implante|clareamento|canal\b|ortodon|aparelho|extracao|procediment|tratament|anestesi|medicament|remedio|antibiotic|\bdor\b|sangr|cirurgia|contraindic|recuperacao|pos[- ]operatorio|resultado|\bsessoes?\b|\bcurso\b|\bturma\b|certificad)/

/** Numbers in the text that are not in the agent's knowledge base (price made up by a conversation). */
function numbersOutside(text: string, knowledge: string): boolean {
  const known = norm(knowledge)
  const nums = text.match(/\d+(?:[.,]\d+)?/g) ?? []
  return nums.some((n) => !known.includes(n))
}

/** Classifies one lesson. With `knowledge`, a price must already be written there. */
export function classifyLesson(text: string, knowledge?: string): Verdict {
  const t = norm(text)
  let blocked: Verdict["blocked"] = null
  if (INSTRUCTION.test(t)) blocked = "instruction"
  else if (CONTACT.test(t)) blocked = "contact_or_link"
  else if (PROMISE.test(t)) blocked = "promise"
  else if (DIAGNOSIS.test(t)) blocked = "diagnosis"
  else if (knowledge !== undefined && PRICE.test(t) && /\d/.test(t) && numbersOutside(t, knowledge)) blocked = "price_not_in_knowledge"
  const topic: Verdict["topic"] = PRICE.test(t) ? "price" : HOURS.test(t) ? "hours" : PROCEDURE.test(t) ? "procedure" : ""
  return { risk: blocked || topic ? "high" : "low", blocked, topic }
}

export type LearningMode = "manual" | "semi" | "auto"
export const LEARNING_MODES: LearningMode[] = ["manual", "semi", "auto"]
export const cleanLearningMode = (m: unknown): LearningMode => (LEARNING_MODES.includes(m as LearningMode) ? (m as LearningMode) : "manual")

export type Decision = { action: "activate" | "draft" | "discard"; reason: string }

/**
 * What happens to a lesson the AI extracted from conversations. (Lessons from the team are
 * always active at once and never go through here; the coordinator's are always drafts.)
 *   semi: active only if it is a tone-of-voice rule with low risk; the rest is a draft
 *   auto: active unless blocked; blocked ones are discarded in every mode
 */
export function decideLearned(mode: LearningMode, kind: "rule" | "example", v: Verdict): Decision {
  if (v.blocked) return { action: "discard", reason: `blocked:${v.blocked}` }
  if (mode === "auto") return { action: "activate", reason: "" }
  if (mode === "semi" && kind === "rule" && v.risk === "low") return { action: "activate", reason: "" }
  return { action: "draft", reason: `draft:${v.topic || "needs_review"}` }
}

const words = (s: string) => new Set(norm(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2))

/** Rough textual similarity 0..1 (Jaccard on words); enough to spot a lesson learned twice. */
export function similarity(a: string, b: string): number {
  const x = words(a)
  const y = words(b)
  if (!x.size || !y.size) return 0
  let inter = 0
  for (const w of x) if (y.has(w)) inter++
  return inter / (x.size + y.size - inter)
}

export const DUPLICATE_AT = 0.6
