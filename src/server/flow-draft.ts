// The visual editor's server side: load the graph to draw, save drafts, turn the
// automation on, and go back to the form. Saving never touches what is live; only
// `publishFlow` (the owner pressing "Activar") makes a new version.

import type { Db } from "./db"
import { compileWizard, wizardFromGraph, type CompiledTrigger } from "./engine/compile"
import { cleanGraph } from "./engine/clean"
import type { Graph } from "./engine/graph"
import { hasErrors, validateGraph, type GraphIssue } from "./engine/validate"
import { publishGraph } from "./automations"
import { accountFields } from "./ai/contact-data"
import { ensurePipeline } from "./crm"
import { defaultWizard, validateWizard, type Wizard } from "@/lib/wizard"
import type { Locale } from "@/lib/i18n/locale"
import { getMessages } from "@/lib/i18n"

export type FlowLoad = {
  id: string
  name: string
  accountId: string
  username: string
  status: "draft" | "live" | "stopped"
  kind: "quick" | "flow"
  graph: Graph
  /** the editor has unsaved-to-live changes: draft_graph exists */
  hasDraft: boolean
  trigger: { scope: string; words: string[] }
  /** What the "Actions" step can pick from: this account's tags, fields and funnel stages. */
  catalog: { tags: string[]; fields: { key: string; label: string; type: string; options: string[] | null }[]; stages: string[] }
}

type Row = {
  id: string
  name: string
  ig_account_id: string
  username: string
  status: "draft" | "live" | "stopped"
  kind: "quick" | "flow"
  wizard: Partial<Wizard>
  draft_graph: Graph | null
  live_graph: Graph | null
  post_scope: string | null
  media_ids: string[] | null
  keywords_include: string[] | null
  keywords_exclude: string[] | null
  public_replies: string[] | null
}

async function row(db: Db, userId: string, id: string): Promise<Row | null> {
  const [a] = await db.query<Row>(
    `select a.id, a.name, a.ig_account_id, acc.username, a.status, a.kind, a.wizard, a.draft_graph, v.graph live_graph,
       t.post_scope, t.media_ids, t.keywords_include, t.keywords_exclude, t.public_replies
     from automations a
     join ig_accounts acc on acc.id = a.ig_account_id
     left join automation_versions v on v.id = a.live_version_id
     left join lateral (select * from triggers where automation_id = a.id order by created_at limit 1) t on true
     where a.id = $2 and acc.user_id = $1`,
    [userId, id],
  )
  return a ?? null
}

/** The wizard that holds the trigger: the saved one, or rebuilt from the live trigger. */
function wizardOf(a: Row): Wizard {
  const saved = a.wizard && "opening" in a.wizard ? (a.wizard as Wizard) : null
  const w = saved ?? wizardFromGraph({ name: a.name, accountId: a.ig_account_id }, a.live_graph, a.post_scope ? a : null)
  return { ...w, accountId: a.ig_account_id }
}

export async function loadFlow(db: Db, userId: string, id: string, locale: Locale): Promise<FlowLoad | null> {
  const a = await row(db, userId, id)
  if (!a) return null
  const w = wizardOf(a)
  // no draft yet: start from what is live, or from what the form would build
  const graph = a.draft_graph ?? a.live_graph ?? compileWizard(w.opening?.text !== undefined ? w : defaultWizard(a.ig_account_id), locale).graph
  const t = compileWizard(w, locale).trigger
  const [tags, fields, pipeline] = await Promise.all([
    db.query<{ name: string }>(`select name from tags where ig_account_id = $1 order by name limit 200`, [a.ig_account_id]),
    accountFields(db, a.ig_account_id),
    ensurePipeline(db, a.ig_account_id),
  ])
  return {
    id: a.id,
    name: a.name,
    accountId: a.ig_account_id,
    username: a.username,
    status: a.status,
    kind: a.kind,
    graph,
    hasDraft: !!a.draft_graph,
    trigger: { scope: t.post_scope, words: t.keywords_include },
    catalog: {
      tags: tags.map((x) => x.name),
      fields: fields.map((x) => ({ key: x.key, label: x.label, type: x.type, options: x.options ?? null })),
      stages: pipeline.stages.filter((s) => s.kind !== "lost").map((s) => s.name),
    },
  }
}

export type DraftResult = { ok: true; issues: GraphIssue[] } | { ok: false; error: "not_found" | "bad_graph" }

/** Saves the drawing as a draft. Never validates for going live: a half-built flow is fine here. */
export async function saveFlowDraft(db: Db, userId: string, id: string, raw: unknown): Promise<DraftResult> {
  const graph = cleanGraph(raw)
  if (!graph) return { ok: false, error: "bad_graph" }
  const rows = await db.query(
    `update automations a set draft_graph = $3, kind = 'flow', updated_at = now()
     from ig_accounts acc where a.id = $2 and acc.id = a.ig_account_id and acc.user_id = $1 returning a.id`,
    [userId, id, JSON.stringify(graph)],
  )
  return rows.length ? { ok: true, issues: validateGraph(graph) } : { ok: false, error: "not_found" }
}

export type PublishResult =
  | { ok: true }
  | {
      ok: false
      error: "not_found" | "no_draft" | "invalid"
      issues?: GraphIssue[]
      /** problems of the trigger, which is edited in the form */ triggerIssues?: string[]
    }

const TRIGGER_FIELDS = ["name", "accountId", "include", "posts", "publicReplies"]

/** Owner's "Activar": validates, then makes the draft the live version with the trigger of the form. */
export async function publishFlow(db: Db, userId: string, id: string, locale: Locale): Promise<PublishResult> {
  const a = await row(db, userId, id)
  if (!a) return { ok: false, error: "not_found" }
  if (!a.draft_graph) return { ok: false, error: "no_draft" }
  const issues = validateGraph(a.draft_graph)
  if (hasErrors(issues)) return { ok: false, error: "invalid", issues }
  const w = wizardOf(a)
  const triggerIssues = validateWizard(w, locale)
    .filter((i) => TRIGGER_FIELDS.includes(i.field))
    .map((i) => i.message)
  if (triggerIssues.length) return { ok: false, error: "invalid", triggerIssues }
  const trigger: CompiledTrigger = compileWizard(w, locale).trigger
  await db.tx(async (q) => {
    await publishGraph(q, id, a.ig_account_id, a.draft_graph!, trigger)
    await q.query(`update automations set draft_graph = null where id = $1`, [id])
  })
  return { ok: true }
}

/** The trigger this automation would go live with (the form's), for the conflict check before activating. */
export async function flowTrigger(db: Db, userId: string, id: string, locale: Locale): Promise<CompiledTrigger | null> {
  const a = await row(db, userId, id)
  return a ? compileWizard(wizardOf(a), locale).trigger : null
}

/** Back to the form: the drawing is discarded; what is live keeps running until the form publishes again. */
export async function resetToForm(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db.query(
    `update automations a set draft_graph = null, kind = 'quick'
     from ig_accounts acc where a.id = $2 and acc.id = a.ig_account_id and acc.user_id = $1 returning a.id`,
    [userId, id],
  )
  return rows.length > 0
}

export type CreateFlowResult = { ok: true; id: string } | { ok: false; error: "name" | "account" }

/** A new automation born in the visual editor: a draft with the trigger of the form's defaults and one first message. */
export async function createFlowAutomation(db: Db, userId: string, input: { name: string; accountId: string }, locale: Locale): Promise<CreateFlowResult> {
  const name = input.name.trim().slice(0, 80)
  if (!name) return { ok: false, error: "name" }
  const [acc] = await db.query(`select id from ig_accounts where id = $1 and user_id = $2`, [input.accountId, userId])
  if (!acc) return { ok: false, error: "account" }
  const w: Wizard = { ...defaultWizard(input.accountId, locale), name }
  const graph: Graph = {
    start: "open",
    nodes: [{ id: "open", type: "send_message", private_reply: true, text: w.opening.text, step: "dm_sent", pos: { x: 0, y: 0 } }],
  }
  const [a] = await db.query<{ id: string }>(
    `insert into automations (ig_account_id, name, kind, template, status, wizard, draft_graph) values ($1, $2, 'flow', 'comment_dm', 'draft', $3, $4) returning id`,
    [input.accountId, name, JSON.stringify(w), JSON.stringify(graph)],
  )
  return { ok: true, id: a.id }
}

export type TriggerResult = { ok: true } | { ok: false; issues: { field: string; message: string }[] }

/** Saves only the trigger (name, posts, words, public replies) of an automation drawn in the editor. The messages stay as drawn. */
export async function saveFlowTrigger(db: Db, userId: string, id: string, w: Wizard, locale: Locale): Promise<TriggerResult> {
  const a = await row(db, userId, id)
  if (!a || a.kind !== "flow") return { ok: false, issues: [{ field: "name", message: getMessages(locale).flow.notFound }] }
  const cur = wizardOf(a)
  const next: Wizard = {
    ...cur,
    name: w.name,
    scope: w.scope,
    posts: w.posts,
    match: w.match,
    include: w.include,
    exclude: w.exclude,
    publicReplies: w.publicReplies,
    accountId: a.ig_account_id,
  }
  const issues = validateWizard(next, locale).filter((i) => TRIGGER_FIELDS.includes(i.field))
  if (issues.length) return { ok: false, issues }
  await db.query(`update automations set name = $2, wizard = $3, updated_at = now() where id = $1`, [id, next.name.trim(), JSON.stringify(next)])
  return { ok: true }
}
