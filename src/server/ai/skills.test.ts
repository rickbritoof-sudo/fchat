import { randomBytes } from "node:crypto"
import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import type { AiClient, ChatMessage } from "./openrouter"
import { saveApiKey } from "./settings"
import { runTurn } from "./assistant"
import { firstAgentId, createAgent } from "./agents"
import { addLesson } from "./lessons"
import { buildMessages, systemPrompt } from "./prompt"
import { selectSkills, stems, MAX_LOADED_SKILLS, type Skill } from "./skills"

const KEY = randomBytes(32).toString("base64")
const SKILLS_DIR = path.join(process.cwd(), "docs", "skills")

/** The library written in docs/skills (phase 1), read as it is on disk. */
function library(): Skill[] {
  return readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const raw = readFileSync(path.join(SKILLS_DIR, d.name, "SKILL.md"), "utf8")
      const m = raw.match(/^---\nname: (.+)\ndescription: (.+)\n---\n([\s\S]*)$/)!
      return { id: d.name, name: m[1], description: m[2], body: m[3], enabled: true, version: 1 }
    })
}

function fakeAi() {
  const calls: ChatMessage[][] = []
  const ai: AiClient = {
    async chat({ messages, models }) {
      calls.push(messages)
      return { text: "Claro!", model: models[0], promptTokens: 1, completionTokens: 1, costUsd: 0 }
    },
  }
  return { ai, calls }
}

describe("skills: progressive disclosure", () => {
  let db: Db
  let userId: string
  let agent: string

  async function insertSkills(agentId: string, skills: Skill[]) {
    const ids: Record<string, string> = {}
    for (const s of skills) {
      const [r] = await db.query<{ id: string }>(
        `insert into ai_skills (agent_id, name, description, body) values ($1,$2,$3,$4) returning id`,
        [agentId, s.name, s.description, s.body],
      )
      ids[s.name] = r.id
    }
    return ids
  }

  beforeEach(async () => {
    delete process.env.OPENROUTER_API_KEY
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    await saveApiKey(db, userId, "sk-or-v1-x", KEY)
    agent = (await firstAgentId(db, userId))!
    await db.query(`update ai_settings set model = 'm/m' where user_id = $1`, [userId])
  })

  it("an agent without skills gets exactly the same prompt as before", async () => {
    const cfg = { assistantName: "Ana", businessName: "Clínica", knowledge: "Base", tone: "", lessons: [] }
    expect(systemPrompt({ ...cfg, skills: undefined })).toBe(systemPrompt(cfg))
    expect(systemPrompt(cfg)).not.toContain("HABILIDADES")
    const { ai, calls } = fakeAi()
    await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "Oi" })
    expect(calls[0][0].content).not.toContain("HABILIDADES")
  })

  it("sends only the index of every skill and the body of the ones that apply", async () => {
    await insertSkills(agent, library())
    const { ai, calls } = fakeAi()
    await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "Oi, quero saber das turmas" })
    const sys = calls[0][0].content as string
    // index: all nine
    for (const s of library()) expect(sys).toContain(`- ${s.name}: `)
    // loaded for a DM: the DM skill and the voice; not the ads, posts or follow-up bodies
    expect(sys).toContain("HABILIDADE EM USO: responder-dm")
    expect(sys).toContain("HABILIDADE EM USO: voz-do-negocio")
    expect(sys).not.toContain("HABILIDADE EM USO: criar-anuncio")
    expect(sys).not.toContain("HABILIDADE EM USO: follow-up-24h")
  })

  it("loads a skill when the subject of the message matches its description", () => {
    const skills = library()
    const names = (text: string, source = "dm") => selectSkills(skills, { source, text }).map((s) => s.name)
    expect(names("quero mandar meu telefone e e-mail para receber o material")).toContain("capturar-lead")
    expect(names("pode agendar um post e uma legenda para o Instagram?")).toContain("criar-post")
    expect(names("bom dia")).toEqual(["responder-dm", "voz-do-negocio"])
    expect(selectSkills(skills, { source: "comment", text: "lindo!" }).map((s) => s.name)).toEqual(["responder-comentario", "voz-do-negocio"])
    expect(selectSkills(skills, { source: "followup", text: "" }).map((s) => s.name)).toContain("follow-up-24h")
  })

  it("never loads more than the limit, and a disabled skill does not exist for the turn", async () => {
    const skills = library()
    const all = selectSkills(skills, { source: "dm", text: "post anúncio telefone e-mail material equipe humano comentário lead funil etiqueta" })
    expect(all.length).toBeLessThanOrEqual(MAX_LOADED_SKILLS)
    const ids = await insertSkills(agent, skills)
    await db.query(`update ai_skills set enabled = false where id = $1`, [ids["responder-dm"]])
    const { ai, calls } = fakeAi()
    await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "Oi" })
    expect(calls[0][0].content).not.toContain("responder-dm")
  })

  it("keeps skills of another agent out of the prompt", async () => {
    const other = await createAgent(db, userId, "Outro")
    await insertSkills(other, [{ id: "", name: "so-do-outro", description: "assunto secreto do outro agente", body: "SEGREDO", enabled: true, version: 1 }])
    await insertSkills(agent, library().slice(0, 1))
    const { ai, calls } = fakeAi()
    await runTurn({ db, ai, encKey: KEY }, { userId, agentId: agent, source: "dm", history: [], text: "assunto secreto" })
    expect(calls[0][0].content).not.toContain("so-do-outro")
    expect(calls[0][0].content).not.toContain("SEGREDO")
  })

  it("a lesson of a skill goes along only when that skill is loaded; loose lessons always do", async () => {
    const ids = await insertSkills(agent, library())
    const l1 = await addLesson(db, userId, { kind: "rule", answer: "REGRA-DA-VOZ" })
    const l2 = await addLesson(db, userId, { kind: "rule", answer: "REGRA-DO-ANUNCIO" })
    await addLesson(db, userId, { kind: "rule", answer: "REGRA-SOLTA" })
    await db.query(`update ai_lessons set skill_id = $2 where id = $1`, [l1.id, ids["voz-do-negocio"]])
    await db.query(`update ai_lessons set skill_id = $2 where id = $1`, [l2.id, ids["criar-anuncio"]])
    const { ai, calls } = fakeAi()
    await runTurn({ db, ai, encKey: KEY }, { userId, source: "dm", history: [], text: "Oi" })
    const sys = calls[0][0].content as string
    expect(sys).toContain("REGRA-DA-VOZ")
    expect(sys).toContain("REGRA-SOLTA")
    expect(sys).not.toContain("REGRA-DO-ANUNCIO")
  })

  it("hard rules stay in the base prompt, before any skill text", () => {
    const skills = library()
    const sys = systemPrompt({ assistantName: "", businessName: "", knowledge: "B", tone: "", skills: { all: skills, loaded: skills.slice(0, 2) } })
    expect(sys.indexOf("Nunca invente preços")).toBeGreaterThan(-1)
    expect(sys.indexOf("Nunca invente preços")).toBeLessThan(sys.indexOf("HABILIDADES"))
  })

  it("minimum eval: prompt size per turn, all skills inlined (monolith) vs progressive", () => {
    const skills = library()
    const base = { assistantName: "Ana", businessName: "Clínica", knowledge: "Base de conhecimento do negócio", tone: "" }
    const monolith = systemPrompt({ ...base, skills: { all: skills, loaded: skills } }).length
    const turns = [
      ["dm", "Oi, quanto tempo dura o curso?"],
      ["dm", "quero receber o material, meu telefone é 11 99999"],
      ["comment", "que lindo!"],
      ["followup", ""],
      ["dm", "vocês fazem post sobre isso?"],
    ] as const
    const sizes = turns.map(([source, text]) => {
      const loaded = selectSkills(skills, { source, text })
      return systemPrompt({ ...base, skills: { all: skills, loaded } }).length
    })
    console.log(`[eval skills] monólito=${monolith} chars; progressivo por turno=${sizes.join(", ")}`)
    for (const s of sizes) expect(s).toBeLessThan(monolith)
    expect(buildMessages({ ...base }, [], "x")[0].content).toBeTruthy()
    expect(stems("Comentários dos Pacientes")).toEqual(stems("comentario pacientes"))
  })
})
