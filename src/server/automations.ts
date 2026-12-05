// Save, publish and delete automations made with the wizard.
// Publishing = new graph version + new trigger; runs in progress
// finish with the version they started with.

import type { Db } from "./db"
import { validateWizard, type Wizard, type WizardIssue } from "@/lib/wizard"
import { fmt, quote, type Locale } from "@/lib/i18n/locale"
import { getMessages } from "@/lib/i18n"
import { matchesKeyword } from "@/lib/keywords"
import { compileWizard, wizardFromGraph, type CompiledTrigger } from "./engine/compile"
import type { Graph } from "./engine/graph"

export type SaveResult =
  | { ok: true; id: string; warnings: string[] }
  | { ok: false; issues: WizardIssue[] }

const isUnique = (e: unknown, name: string) => (e as { code?: string; constraint?: string; message?: string })?.code === "23505" && String((e as { message?: string }).message ?? "").includes(name)

/** New immutable graph version + the trigger for it, and the automation goes live. Used by the form and the visual editor. */
export async function publishGraph(q: Db, automationId: string, accountId: string, graph: Graph, trigger: CompiledTrigger) {
  const [{ v }] = await q.query<{ v: number }>(`select coalesce(max(version), 0) + 1 v from automation_versions where automation_id = $1`, [automationId])
  const [ver] = await q.query<{ id: string }>(
    `insert into automation_versions (automation_id, version, graph) values ($1, $2, $3) returning id`,
    [automationId, v, JSON.stringify(graph)],
  )
  await q.query(`update automations set live_version_id = $2, status = 'live' where id = $1`, [automationId, ver.id])
  // still waiting for the "next post" with the same scope: keep the post already assigned
  const [prev] = await q.query<{ post_scope: string; media_id: string | null; armed_at: Date | null }>(
    `select post_scope, media_id, armed_at from triggers where automation_id = $1 order by created_at limit 1`,
    [automationId],
  )
  await q.query(`delete from triggers where automation_id = $1`, [automationId])
  const keepNext = trigger.post_scope === "next" && prev?.post_scope === "next"
  await q.query(
    `insert into triggers (automation_id, ig_account_id, type, post_scope, media_id, media_ids, keywords_include,
       keywords_exclude, match, public_replies, is_active, armed_at)
     values ($1, $2, 'comment', $3, $4, $5, $6, $7, $8, $9, true, $10)`,
    [
      automationId,
      accountId,
      trigger.post_scope,
      keepNext ? prev.media_id : null,
      trigger.media_ids,
      trigger.keywords_include,
      trigger.keywords_exclude,
      trigger.match,
      trigger.public_replies,
      trigger.post_scope === "next" ? (keepNext && prev.armed_at ? prev.armed_at : new Date()) : null,
    ],
  )
}

export async function saveAutomation(db: Db, userId: string, id: string | null, w: Wizard, publish: boolean, locale: Locale = "es"): Promise<SaveResult> {
  const t = getMessages(locale).wizard
  const issues = publish ? validateWizard(w, locale) : validateWizard(w, locale).filter((i) => i.field === "name" || i.field === "accountId")
  if (issues.length) return { ok: false, issues }

  const [acc] = await db.query(`select id from ig_accounts where id = $1 and user_id = $2`, [w.accountId, userId])
  if (!acc) return { ok: false, issues: [{ field: "accountId", message: t.errNotYours }] }

  try {
    const savedId = await db.tx(async (q) => {
      let aid = id
      if (aid) {
        const [flow] = await q.query<{ kind: string }>(
          `select a.kind from automations a join ig_accounts acc on acc.id = a.ig_account_id where a.id = $2 and acc.user_id = $1`,
          [userId, aid],
        )
        if (flow?.kind === "flow") throw new Error("VISUAL_ONLY")
        const [own] = await q.query(
          `update automations a set name = $3, wizard = $4, ig_account_id = $5
           from ig_accounts acc where a.id = $2 and acc.id = a.ig_account_id and acc.user_id = $1 returning a.id`,
          [userId, aid, w.name.trim(), JSON.stringify(w), w.accountId],
        )
        if (!own) throw new Error("NOT_FOUND")
      } else {
        const [a] = await q.query<{ id: string }>(
          `insert into automations (ig_account_id, name, kind, template, status, wizard)
           values ($1, $2, 'quick', 'comment_dm', 'draft', $3) returning id`,
          [w.accountId, w.name.trim(), JSON.stringify(w)],
        )
        aid = a.id
      }
      if (publish) {
        const { graph, trigger } = compileWizard(w, locale)
        await publishGraph(q, aid!, w.accountId, graph, trigger)
      }
      return aid!
    })
    return { ok: true, id: savedId, warnings: publish ? await conflicts(db, savedId, locale) : [] }
  } catch (e) {
    if ((e as Error).message === "VISUAL_ONLY") return { ok: false, issues: [{ field: "name", message: t.errVisualOnly }] }
    if ((e as Error).message === "NOT_FOUND") return { ok: false, issues: [{ field: "name", message: t.errNotFound }] }
    if (isUnique(e, "one_armed_next_post")) {
      return {
        ok: false,
        issues: [{ field: "posts", message: t.errNextTaken }],
      }
    }
    throw e
  }
}

/**
 * Other active automations of the same account that may reply to the same comment,
 * and which one wins there, with the same rules as `matchTrigger` in the engine.
 */
async function conflicts(db: Db, id: string, locale: Locale): Promise<string[]> {
  const [t1] = await db.query<{ ig_account_id: string } & ConflictTrigger>(
    `select ig_account_id, post_scope, match, keywords_include, media_ids from triggers where automation_id = $1 and type = 'comment' limit 1`,
    [id],
  )
  return t1 ? findConflicts(db, t1.ig_account_id, id, t1, locale) : []
}

type ConflictTrigger = { post_scope: string; match: string; keywords_include: string[]; media_ids: string[] }

/** The same check for a trigger that is not published yet (the coordinator refuses to activate over a conflict). */
export async function findConflicts(db: Db, accountId: string, excludeId: string | null, t1: ConflictTrigger, locale: Locale = "es"): Promise<string[]> {
  const t = getMessages(locale).wizard
  type Row = { name: string; scope1: string; scope2: string; match1: string; match2: string; kw1: string[]; kw2: string[] }
  const rows = await db.query<Row>(
    `select a2.name, $3::text scope1, t2.post_scope scope2, $4::text match1, t2.match match2,
       $5::text[] kw1, t2.keywords_include kw2
     from triggers t2
     join automations a2 on a2.id = t2.automation_id and a2.status = 'live'
     where t2.ig_account_id = $1 and t2.automation_id is distinct from $2 and t2.is_active and t2.type = 'comment'
       and ($3 <> 'specific' or t2.post_scope <> 'specific' or $6::text[] && t2.media_ids)`,
    [accountId, excludeId, t1.post_scope, t1.match, t1.keywords_include, t1.media_ids],
  )
  const isAny = (match: string, kw: string[]) => match === "any" || kw.length === 0
  // two keywords overlap when a comment can fire both: "link" and "the link" do
  const overlap = (a: string, b: string) => matchesKeyword(a, b) || matchesKeyword(b, a)
  const out: string[] = []
  for (const r of rows) {
    const any1 = isAny(r.match1, r.kw1)
    const any2 = isAny(r.match2, r.kw2)
    const shared = any1 || any2 ? [] : r.kw1.filter((k) => r.kw2.some((k2) => overlap(k, k2)))
    if (!any1 && !any2 && !shared.length) continue
    const post1 = r.scope1 !== "any"
    const post2 = r.scope2 !== "any"
    const words = shared.map((k) => quote(locale, k)).join(", ")
    if (post1 && !post2) out.push(fmt(shared.length ? t.warnPostWinsShared : t.warnPostWinsAny, { name: r.name, words }))
    else if (!post1 && post2) out.push(fmt(shared.length ? t.warnGlobalLosesShared : t.warnGlobalLosesAny, { name: r.name, words }))
    else out.push(shared.length ? fmt(t.warnShared, { name: r.name, words }) : fmt(t.warnAny, { name: r.name }))
  }
  return out
}

export async function deleteAutomation(db: Db, userId: string, id: string): Promise<boolean> {
  const rows = await db.query(
    `delete from automations a using ig_accounts acc
     where a.id = $2 and acc.id = a.ig_account_id and acc.user_id = $1 returning a.id`,
    [userId, id],
  )
  return rows.length > 0
}

/** The wizard state for editing: the saved one, or rebuilt from the graph. */
export async function loadWizard(db: Db, userId: string, id: string): Promise<{ wizard: Wizard; status: string; kind: string } | null> {
  const [a] = await db.query<{
    name: string
    ig_account_id: string
    status: string
    kind: string
    wizard: Partial<Wizard>
    graph: Graph | null
    post_scope: string | null
    media_ids: string[] | null
    keywords_include: string[] | null
    keywords_exclude: string[] | null
    public_replies: string[] | null
  }>(
    `select a.name, a.ig_account_id, a.status, a.kind, a.wizard, v.graph,
       t.post_scope, t.media_ids, t.keywords_include, t.keywords_exclude, t.public_replies
     from automations a
     join ig_accounts acc on acc.id = a.ig_account_id
     left join automation_versions v on v.id = a.live_version_id
     left join lateral (select * from triggers where automation_id = a.id order by created_at limit 1) t on true
     where a.id = $2 and acc.user_id = $1`,
    [userId, id],
  )
  if (!a) return null
  const saved = a.wizard && "opening" in a.wizard ? (a.wizard as Wizard) : null
  const wizard =
    saved ?? wizardFromGraph({ name: a.name, accountId: a.ig_account_id }, a.graph, a.post_scope ? a : null)
  return { wizard: { ...wizard, accountId: a.ig_account_id }, status: a.status, kind: a.kind }
}

/** Turns a published automation on or off (its trigger too). False if it is not this user's or was never published. */
export async function setAutomationLive(db: Db, userId: string, id: string, status: "live" | "stopped"): Promise<boolean> {
  return db.tx(async (q) => {
    const [a] = await q.query<{ id: string }>(
      `update automations a set status = $3
       from ig_accounts acc
       where a.id = $2 and acc.id = a.ig_account_id and acc.user_id = $1 and a.live_version_id is not null
       returning a.id`,
      [userId, id, status],
    )
    if (!a) return false
    await q.query(
      `update triggers set is_active = $2,
         armed_at = case when $2 and post_scope = 'next' and media_id is null then now() else armed_at end
       where automation_id = $1`,
      [id, status === "live"],
    )
    return true
  })
}
