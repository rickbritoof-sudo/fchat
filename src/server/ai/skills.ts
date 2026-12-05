// Skills of an agent, with progressive disclosure: every turn the model sees only the
// name and description of each enabled skill; the full body of a skill is added only when
// the subject of the message matches it, and is dropped at the end of the turn (nothing is
// kept between turns). Hard rules (human handoff, the 24 h window, never inventing prices,
// per-account isolation) stay in code and in the base rules of prompt.ts: a skill body can
// refine how to answer, it cannot lift them.

import type { Db } from "../db"

/** Limits shared by the dashboard and the coordinator API. */
export const SKILL_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/
export const SKILL_NAME_MAX = 64
export const SKILL_DESCRIPTION_MAX = 1024
export const MAX_SKILLS_PER_AGENT = 50

export type Skill = { id: string; name: string; description: string; body: string; enabled: boolean; version: number }

/** Max skill bodies loaded in one turn. */
export const MAX_LOADED_SKILLS = 3
/** Max characters of one skill body sent to the model (about 5,000 tokens). */
export const MAX_SKILL_BODY = 18_000
/** Words in common needed to say a message matches a skill description. */
export const MATCH_MIN_SCORE = 2

/** Enabled skills of one agent (never another agent's: the filter is by agent id). */
export async function listEnabledSkills(db: Db, agentId: string): Promise<Skill[]> {
  const rows = await db.query<Skill>(
    `select id, name, description, body, enabled, version from ai_skills where agent_id = $1 and enabled order by name`,
    [agentId],
  )
  return rows
}

const STOP = new Set(
  "para como quando onde qual quais quer queria gostaria tenho tinha esta esse essa isso aqui sobre pelo pela mais muito pode podem fazer faz use usar uso depois antes cada toda todo todas todos sempre nunca ainda ficar fica seja sendo deve devem entre sem com uma uns umas dos das nos nas que por ele ela eles elas voce voces".split(" "),
)

/** Lowercase, no accents, words of 4+ letters cut to 5 (so "comentário" meets "comentarios"). */
export function stems(text: string): Set<string> {
  const out = new Set<string>()
  for (const w of text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (w.length < 4 || STOP.has(w)) continue
    out.add(w.slice(0, 5))
  }
  return out
}

/** What kind of turn it is selects the skills that always apply to it, by name. */
const BY_SOURCE: Record<string, string[]> = {
  dm: ["responder-dm"],
  simulator: ["responder-dm"],
  comment: ["responder-comentario"],
  followup: ["follow-up-24h"],
}
/** Needed in every text that goes to the public. */
const ALWAYS = ["voz-do-negocio"]

/** The skills whose body goes into this turn. */
export function selectSkills(skills: Skill[], opts: { source: string; text: string }): Skill[] {
  const picked = new Map<string, Skill>()
  const byName = new Map(skills.map((s) => [s.name, s]))
  for (const n of [...(BY_SOURCE[opts.source] ?? []), ...ALWAYS]) {
    const s = byName.get(n)
    if (s) picked.set(s.name, s)
  }
  const msg = stems(opts.text)
  const scored = skills
    .filter((s) => !picked.has(s.name))
    .map((s) => {
      const d = stems(`${s.name.replace(/-/g, " ")} ${s.description}`)
      let score = 0
      for (const w of msg) if (d.has(w)) score++
      return { s, score }
    })
    .filter((x) => x.score >= MATCH_MIN_SCORE)
    .sort((a, b) => b.score - a.score || a.s.name.localeCompare(b.s.name))
  for (const { s } of scored) {
    if (picked.size >= MAX_LOADED_SKILLS) break
    picked.set(s.name, s)
  }
  return [...picked.values()].slice(0, MAX_LOADED_SKILLS)
}

/** The prompt block: the index of every enabled skill and the body of the loaded ones. */
export function skillsBlock(all: Skill[], loaded: Skill[]): string[] {
  if (!all.length) return []
  return [
    "",
    "HABILIDADES (índice; o texto completo da habilidade só aparece quando o assunto pede)",
    ...all.map((s) => `- ${s.name}: ${s.description}`),
    ...loaded.flatMap((s) => [
      "",
      `HABILIDADE EM USO: ${s.name} (siga; as REGRAS acima valem mais e nada fora da base pode ser inventado)`,
      s.body.trim().slice(0, MAX_SKILL_BODY),
    ]),
  ]
}
