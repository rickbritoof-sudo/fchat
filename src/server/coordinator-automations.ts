// Coordinator API, phase C3: comment → DM automations of an account (see API_COORDENADOR.md).
//
//   POST /automations                  create one; it is always born a draft (never live)
//   PATCH /automations/{id}            change the content; a live one keeps running the
//                                      published version until it is activated again
//   POST /automations/{id}/activate    publish and turn on: needs the owner's yes; refuses
//                                      missing content and conflicts with other live ones
//   POST /automations/{id}/pause       turn off (no confirmation needed)
//   POST /automations/{id}/test        dry run: would this comment fire it, which automation
//                                      would win, and the messages the person would get.
//                                      Sends nothing.
//
// The body uses the same names that GET /automations/{id} returns under `content`.

import type { Db } from "./db"
import { defaultWizard, LEAD_FIELDS, previewMessages, validateWizard, type LeadField, type Wizard } from "@/lib/wizard"
import { matchesKeyword } from "@/lib/keywords"
import { classifyLesson } from "./ai/guardrails"
import { findConflicts, loadWizard, saveAutomation, setAutomationLive } from "./automations"
import { compileWizard } from "./engine/compile"
import { textMatches, triggerRank } from "./engine/engine"
import { automationDetailRead } from "./coordinator-read"
import { loadFlow } from "./flow-draft"
import { flowActivateApi } from "./coordinator-flow"
import { audit, fail, isRes, needsOwner, object, type Actor, type Res } from "./coordinator-agents"

const UUID = /^[0-9a-f-]{36}$/i
const CONTENT = ["name", "scope", "posts", "match", "keywords", "excludedKeywords", "publicReplies", "firstDm", "askFollow", "askData", "linkDm"]
const META = ["accountId", "confirmedByOwner", "acceptConflicts"]

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v)
const strList = (v: unknown) => Array.isArray(v) && v.every((x) => typeof x === "string")
const str = (v: unknown, def: string) => (typeof v === "string" ? v : def)
const bool = (v: unknown, def: boolean) => (typeof v === "boolean" ? v : def)

/** Applies the fields sent on top of the current wizard. Shape errors are 422; content is checked by validateWizard. */
function merge(w: Wizard, b: Record<string, unknown>): Wizard | Res {
  for (const k of Object.keys(b)) {
    if (!CONTENT.includes(k) && !META.includes(k)) return fail(422, "validation", `unknown field ${k}; allowed: ${CONTENT.join(", ")}`)
  }
  const out: Wizard = structuredClone(w)
  if ("name" in b) {
    if (typeof b.name !== "string") return fail(422, "validation", "name must be text")
    out.name = b.name
  }
  if ("scope" in b) {
    if (b.scope !== "specific" && b.scope !== "any" && b.scope !== "next") return fail(422, "validation", "scope must be specific, any or next")
    out.scope = b.scope
  }
  if ("posts" in b) {
    if (!Array.isArray(b.posts)) return fail(422, "validation", "posts must be a list of post ids (see GET /posts)")
    const ids = b.posts.map((p) => (typeof p === "string" ? p : isObj(p) && typeof p.id === "string" ? p.id : null))
    if (ids.some((x) => !x)) return fail(422, "validation", "each post must be an id or { id }")
    out.posts = ids.map((id) => ({ id: id! }))
  }
  if ("match" in b) {
    if (b.match !== "words" && b.match !== "any") return fail(422, "validation", "match must be words or any")
    out.match = b.match
  }
  for (const [k, field] of [["keywords", "include"], ["excludedKeywords", "exclude"]] as const) {
    if (!(k in b)) continue
    if (!strList(b[k])) return fail(422, "validation", `${k} must be a list of texts`)
    out[field] = b[k] as string[]
  }
  if ("publicReplies" in b) {
    const p = b.publicReplies
    if (!isObj(p) || ("texts" in p && !strList(p.texts))) return fail(422, "validation", "publicReplies must be { on, texts: [] }")
    out.publicReplies = { on: bool(p.on, out.publicReplies.on), texts: (p.texts as string[] | undefined) ?? out.publicReplies.texts }
  }
  if ("firstDm" in b) {
    const p = b.firstDm
    if (!isObj(p)) return fail(422, "validation", "firstDm must be { text, button, extra }")
    let extra = out.opening.extra ?? []
    if ("extra" in p) {
      if (!Array.isArray(p.extra) || !p.extra.every(isObj)) return fail(422, "validation", "firstDm.extra must be a list of { title, kind: url|team, url, reply }")
      const list = p.extra as Record<string, unknown>[]
      if (list.some((x) => x.kind !== "url" && x.kind !== "team")) return fail(422, "validation", "firstDm.extra[].kind must be url or team")
      extra = list.map((x) => ({ title: str(x.title, ""), kind: x.kind as "url" | "team", url: str(x.url, ""), reply: str(x.reply, "") }))
    }
    out.opening = { text: str(p.text, out.opening.text), button: str(p.button, out.opening.button), extra }
  }
  if ("askFollow" in b) {
    const p = b.askFollow
    if (!isObj(p)) return fail(422, "validation", "askFollow must be { on, text, button, maxAsks }")
    if ("maxAsks" in p && (typeof p.maxAsks !== "number" || !Number.isInteger(p.maxAsks) || p.maxAsks < 0 || p.maxAsks > 10)) {
      return fail(422, "validation", "askFollow.maxAsks must be a whole number from 0 to 10")
    }
    out.askFollow = {
      on: bool(p.on, out.askFollow.on),
      text: str(p.text, out.askFollow.text),
      button: str(p.button, out.askFollow.button),
      maxAsks: typeof p.maxAsks === "number" ? p.maxAsks : out.askFollow.maxAsks,
    }
  }
  if ("askData" in b) {
    const p = b.askData
    if (!isObj(p)) return fail(422, "validation", "askData must be { on, text, fields: [name|phone|email] }")
    const cur = out.askData ?? { on: false, text: "", fields: ["name", "phone"] as LeadField[] }
    let fields = cur.fields
    if ("fields" in p) {
      if (!strList(p.fields) || !(p.fields as string[]).every((f) => (LEAD_FIELDS as string[]).includes(f))) {
        return fail(422, "validation", "askData.fields must be a list with name, phone and/or email")
      }
      fields = LEAD_FIELDS.filter((f) => (p.fields as string[]).includes(f))
    }
    out.askData = { on: bool(p.on, cur.on), text: str(p.text, cur.text), fields }
  }
  if ("linkDm" in b) {
    const p = b.linkDm
    if (!isObj(p)) return fail(422, "validation", "linkDm must be { on, text, links: [{ title, url }] }")
    let links = out.link.links
    if ("links" in p) {
      if (!Array.isArray(p.links) || !p.links.every(isObj)) return fail(422, "validation", "linkDm.links must be a list of { title, url }")
      links = (p.links as Record<string, unknown>[]).map((l) => ({ title: str(l.title, ""), url: str(l.url, "") }))
    }
    out.link = { on: bool(p.on, out.link.on !== false), text: str(p.text, out.link.text), links }
  }
  return out
}

/** The texts a person receives cannot promise results, diagnose or tell the AI to ignore its rules. */
function forbidden(w: Wizard): Res | null {
  const texts = [
    w.opening.text,
    ...(w.opening.extra ?? []).map((x) => x.reply),
    w.askFollow.on ? w.askFollow.text : "",
    w.askData?.on ? w.askData.text : "",
    w.link.on !== false ? w.link.text : "",
    ...(w.publicReplies.on ? w.publicReplies.texts : []),
  ]
  for (const t of texts) {
    const v = classifyLesson(t ?? "")
    if (v.blocked === "promise" || v.blocked === "diagnosis" || v.blocked === "instruction") {
      return fail(422, "forbidden_content", `a message cannot ${v.blocked === "promise" ? "promise results" : v.blocked === "diagnosis" ? "diagnose" : "carry instructions to the AI"}: «${t.slice(0, 80)}»`)
    }
  }
  return null
}

async function accountOf(db: Db, userId: string, raw: unknown): Promise<{ id: string } | Res> {
  if (typeof raw !== "string" || !UUID.test(raw)) return fail(422, "account_required", "accountId is required (see GET /accounts)")
  const [acc] = await db.query<{ id: string; user_id: string }>(`select id, user_id from ig_accounts where id = $1`, [raw])
  if (!acc) return fail(404, "not_found", "account not found")
  if (acc.user_id !== userId) return fail(403, "forbidden", "that account does not belong to this installation's owner")
  return { id: acc.id }
}

async function automationOr(db: Db, userId: string, id: string): Promise<{ wizard: Wizard; status: string; kind: string; liveVersion: boolean } | Res> {
  if (!UUID.test(id)) return fail(404, "not_found", "automation not found")
  const w = await loadWizard(db, userId, id)
  if (!w) {
    const [other] = await db.query(`select 1 from automations where id = $1`, [id])
    return other ? fail(403, "forbidden", "that automation does not belong to this installation's owner") : fail(404, "not_found", "automation not found")
  }
  const [a] = await db.query<{ live_version_id: string | null }>(`select live_version_id from automations where id = $1`, [id])
  return { ...w, liveVersion: !!a?.live_version_id }
}

/** The wizard's field names, as this API calls them. */
const API_FIELD: Record<string, string> = { include: "keywords", opening: "firstDm", link: "linkDm" }
const issuesOf = (w: Wizard) => validateWizard(w, "pt").map((i) => ({ field: API_FIELD[i.field] ?? i.field, message: i.message }))

/** The same view as GET /automations/{id}, plus what still blocks activation. */
async function view(db: Db, userId: string, id: string, w: Wizard, status: number, extra: Record<string, unknown> = {}): Promise<Res> {
  const r = await automationDetailRead(db, userId, id)
  const body = r.body as Record<string, unknown>
  return { status, body: { ...body, missingToActivate: issuesOf(w), ...extra } }
}

const invalid = (issues: { field: string; message: string }[]): Res => ({
  status: 422,
  body: { ok: false, error: { code: "validation", message: issues.map((i) => i.message).join("; ") }, issues: issues.map((i) => ({ field: API_FIELD[i.field] ?? i.field, message: i.message })) },
})

const auditSnap = (w: Wizard, status: string) => ({ status, name: w.name, scope: w.scope, posts: w.posts.map((p) => p.id), keywords: w.include })

export async function createAutomationApi(db: Db, a: Actor, raw: unknown): Promise<Res> {
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  const acc = await accountOf(db, a.userId, b.accountId)
  if (isRes(acc)) return acc
  const w = merge({ ...defaultWizard(acc.id, "pt"), posts: [], include: [] }, b)
  if (isRes(w)) return w
  if (!w.name.trim()) return fail(422, "validation", "name is required")
  const bad = forbidden(w)
  if (bad) return bad
  // always a draft: going live is POST /automations/{id}/activate with the owner's yes
  const r = await saveAutomation(db, a.userId, null, w, false, "pt")
  if (!r.ok) return invalid(r.issues)
  await audit(db, a, { action: "automation.create", targetType: "automation", targetId: r.id, after: auditSnap(w, "draft") })
  return view(db, a.userId, r.id, w, 201)
}

export async function updateAutomationApi(db: Db, a: Actor, id: string, raw: unknown): Promise<Res> {
  const cur = await automationOr(db, a.userId, id)
  if (isRes(cur)) return cur
  const b = object(raw)
  if (!b) return fail(422, "validation", "body must be a JSON object")
  if ("accountId" in b && b.accountId !== cur.wizard.accountId) return fail(422, "validation", "an automation does not move to another account; create a new one there")
  if (!Object.keys(b).some((k) => CONTENT.includes(k))) return fail(422, "validation", "nothing to change")
  const w = merge(cur.wizard, b)
  if (isRes(w)) return w
  if (!w.name.trim()) return fail(422, "validation", "name cannot be empty")
  const bad = forbidden(w)
  if (bad) return bad
  const r = await saveAutomation(db, a.userId, id, w, false, "pt")
  if (!r.ok) return invalid(r.issues)
  await audit(db, a, { action: "automation.update", targetType: "automation", targetId: id, before: auditSnap(cur.wizard, cur.status), after: auditSnap(w, cur.status) })
  // a live automation keeps running what was published; these changes go live on the next activate
  return view(db, a.userId, id, w, 200, { pendingChanges: cur.status === "live" })
}

export async function activateAutomationApi(db: Db, a: Actor, id: string, raw: unknown): Promise<Res> {
  const cur = await automationOr(db, a.userId, id)
  if (isRes(cur)) return cur
  // drawn in the visual editor: the flow has its own activation, same rules
  if (cur.kind === "flow") return flowActivateApi(db, a, id, raw)
  const b = object(raw) ?? {}
  if (b.confirmedByOwner !== true) return needsOwner(["activating an automation (it starts sending DMs)"])
  const issues = issuesOf(cur.wizard)
  if (issues.length) return { status: 422, body: { ok: false, error: { code: "incomplete", message: issues.map((i) => i.message).join("; ") }, issues } }
  const bad = forbidden(cur.wizard)
  if (bad) return bad
  const { trigger } = compileWizard(cur.wizard, "pt")
  const conflicts = await findConflicts(db, cur.wizard.accountId, id, trigger, "pt")
  if (conflicts.length && b.acceptConflicts !== true) {
    return {
      status: 422,
      body: { ok: false, error: { code: "conflict", message: "another live automation of this account answers the same comments; show the owner and send acceptConflicts: true if they agree" }, conflicts },
    }
  }
  const r = await saveAutomation(db, a.userId, id, cur.wizard, true, "pt")
  if (!r.ok) return invalid(r.issues)
  await audit(db, a, { action: "automation.activate", targetType: "automation", targetId: id, before: { status: cur.status }, after: { status: "live", conflicts }, confirmed: true })
  return view(db, a.userId, id, cur.wizard, 200, { conflicts })
}

export async function pauseAutomationApi(db: Db, a: Actor, id: string): Promise<Res> {
  const cur = await automationOr(db, a.userId, id)
  if (isRes(cur)) return cur
  if (!cur.liveVersion) return fail(409, "not_published", "this automation was never activated; it is already not answering")
  await setAutomationLive(db, a.userId, id, "stopped")
  await audit(db, a, { action: "automation.pause", targetType: "automation", targetId: id, before: { status: cur.status }, after: { status: "stopped" } })
  return view(db, a.userId, id, cur.wizard, 200)
}

/** Dry run on a comment: nothing is sent and nothing is written. */
export async function testAutomationApi(db: Db, userId: string, id: string, raw: unknown): Promise<Res> {
  const cur = await automationOr(db, userId, id)
  if (isRes(cur)) return cur
  const b = object(raw) ?? {}
  if (typeof b.commentText !== "string") return fail(422, "validation", "commentText is required")
  const postId = typeof b.postId === "string" ? b.postId : null
  const w = cur.wizard
  const { trigger } = compileWizard(w, "pt")
  // drawn in the visual editor: show the draft's (else the live) messages, by step; nothing is sent
  const flow = cur.kind === "flow" ? await loadFlow(db, userId, id, "pt") : null
  const flowMessages = flow
    ? flow.graph.nodes.flatMap((n) => (n.type === "send_message" ? [{ nodeId: n.id, text: n.text, buttons: (n.buttons ?? []).map((x) => x.title) }] : []))
    : null
  const reasons: string[] = []
  if (!textMatches(trigger, b.commentText)) {
    reasons.push(trigger.keywords_exclude.some((k) => matchesKeyword(String(b.commentText), k)) ? "excluded_keyword" : "no_keyword")
  }
  if (trigger.post_scope === "specific" && (!postId || !trigger.media_ids.includes(postId))) reasons.push(postId ? "other_post" : "post_required")
  if (trigger.post_scope === "next") reasons.push("next_post_only")
  const fires = reasons.length === 0 || (reasons.length === 1 && reasons[0] === "next_post_only")

  // which live automation of the same account would answer instead (the engine's priority)
  type T = { automation_id: string; name: string; post_scope: "specific" | "any" | "next"; media_ids: string[]; media_id: string | null; match: "any" | "contains" | "exact"; keywords_include: string[]; keywords_exclude: string[] }
  const others = await db.query<T>(
    `select t.automation_id, a.name, t.post_scope, t.media_ids, t.media_id, t.match, t.keywords_include, t.keywords_exclude
     from triggers t join automations a on a.id = t.automation_id
     where t.ig_account_id = $1 and t.type = 'comment' and t.is_active and a.status = 'live' and a.live_version_id is not null
       and t.automation_id <> $2
     order by t.created_at, t.id`,
    [w.accountId, id],
  )
  const candidates = others
    .filter((t) => textMatches(t, String(b.commentText)))
    .filter((t) => t.post_scope === "any" || (t.post_scope === "specific" ? !!postId && t.media_ids.includes(postId) : !!postId && t.media_id === postId))
  const mine = fires ? [{ automation_id: id, name: w.name, ...trigger, rank: triggerRank(trigger), self: true }] : []
  const ranked = [...candidates.map((t) => ({ ...t, rank: triggerRank(t), self: false })), ...mine].sort((x, y) => x.rank - y.rank)
  // within the same rank the oldest wins; this one is compared as if it were the newest
  const winner = ranked[0] ?? null

  return {
    status: 200,
    body: {
      ok: true,
      sent: false,
      status: cur.status,
      fires,
      reasons,
      wouldAnswer: winner ? { automationId: winner.automation_id, name: winner.name, isThis: winner.self } : null,
      messages: fires ? (flowMessages ?? previewMessages(w, "pt")) : [],
      publicReply: fires && w.publicReplies.on ? w.publicReplies.texts : [],
      missingToActivate: issuesOf(w),
    },
  }
}
