import { readFileSync } from "node:fs"
import path from "node:path"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { recordOrigin } from "./contact-origin"
import { addDealNote, addStage, boardDeals, deleteStage, ensureDeal, ensurePipeline, moveDeal, moveStage, openDeal, updateStage } from "./crm"

async function account(db: Db, n: number) {
  const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ($1, 'x') returning id`, [`u${n}@x.com`])
  const [a] = await db.query<{ id: string }>(
    `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, 'conta', 'x', now()) returning id`,
    [u.id, `ig${n}`],
  )
  return a.id
}
const contact = async (db: Db, acc: string, igsid: string) =>
  (await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid) values ($1, $2) returning id`, [acc, igsid]))[0].id
const deal = async (db: Db, contactId: string) =>
  (
    await db.query<{ id: string; stage_id: string; status: string; lost_reason: string | null; updated_at: Date; closed_at: Date | null }>(
      `select id, stage_id, status, lost_reason, updated_at, closed_at from crm_deals where contact_id = $1 order by created_at desc`,
      [contactId],
    )
  )[0]

describe("crm funnel", () => {
  let db: Db
  let acc: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    acc = await account(db, 1)
  })

  it("each account gets its own default funnel, once", async () => {
    const p1 = await ensurePipeline(db, acc)
    const again = await ensurePipeline(db, acc)
    const other = await ensurePipeline(db, await account(db, 2))
    expect(again.id).toBe(p1.id)
    expect(other.id).not.toBe(p1.id)
    expect(p1.stages.map((s) => [s.name, s.kind])).toEqual([
      ["Novo", "open"],
      ["Em conversa", "open"],
      ["Qualificado", "open"],
      ["Ganho", "won"],
      ["Perdido", "lost"],
    ])
  })

  it("the first touch opens one card in the first stage, never a second one", async () => {
    const c = await contact(db, acc, "a")
    await recordOrigin(db, c, { channel: "instagram_dm" })
    await recordOrigin(db, c, { channel: "instagram_comment" })
    const rows = await db.query(`select * from crm_deals where contact_id = $1`, [c])
    expect(rows).toHaveLength(1)
    const p = await ensurePipeline(db, acc)
    expect((await deal(db, c)).stage_id).toBe(p.stages[0].id)
    const [a] = await db.query(`select kind, by from crm_deal_activities`)
    expect(a).toMatchObject({ kind: "created", by: "system" })
  })

  it("moving: status follows the stage, lost needs a reason, stale moves are refused", async () => {
    const c = await contact(db, acc, "b")
    await ensureDeal(db, c)
    const p = await ensurePipeline(db, acc)
    const [novo, conversa, , ganho, perdido] = p.stages
    let d = await deal(db, c)
    const human = { by: "human" as const }
    expect(await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: conversa.id, expectedUpdatedAt: d.updated_at.toISOString(), actor: human })).toEqual({ ok: true })
    // someone else's view from before the move
    expect(await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: novo.id, expectedUpdatedAt: d.updated_at.toISOString(), actor: human })).toEqual({ ok: false, error: "stale" })
    expect(await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: perdido.id, actor: human })).toEqual({ ok: false, error: "reason_required" })
    expect(await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: perdido.id, lostReason: "achou caro", actor: human })).toEqual({ ok: true })
    d = await deal(db, c)
    expect(d).toMatchObject({ status: "lost", lost_reason: "achou caro" })
    expect(d.closed_at).toBeInstanceOf(Date)
    await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: ganho.id, actor: human })
    expect(await deal(db, c)).toMatchObject({ status: "won", lost_reason: null })
    await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: novo.id, actor: human })
    expect(await deal(db, c)).toMatchObject({ status: "open", closed_at: null })
    const kinds = (await db.query<{ kind: string }>(`select kind from crm_deal_activities order by created_at`)).map((r) => r.kind)
    expect(kinds).toEqual(["created", "moved", "lost", "won", "reopened"])
  })

  it("another account cannot see or move the card", async () => {
    const c = await contact(db, acc, "c")
    await ensureDeal(db, c)
    const d = await deal(db, c)
    const p = await ensurePipeline(db, acc)
    const other = await account(db, 3)
    expect(await moveDeal(db, { dealId: d.id, accountIds: [other], stageId: p.stages[1].id, actor: { by: "human" } })).toEqual({ ok: false, error: "not_found" })
    expect(await addDealNote(db, [other], d.id, "oi", { by: "human" })).toBe(false)
  })

  it("the AI cannot move into or out of a human-only stage", async () => {
    const c = await contact(db, acc, "d")
    await ensureDeal(db, c)
    const p = await ensurePipeline(db, acc)
    await updateStage(db, [acc], p.stages[2].id, { humanOnly: true })
    const d = await deal(db, c)
    expect(await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: p.stages[2].id, actor: { by: "ai" } })).toEqual({ ok: false, error: "human_only" })
    expect(await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: p.stages[2].id, actor: { by: "human" } })).toEqual({ ok: true })
  })

  it("stages: add before won/lost, reorder, delete only when empty and never the last open one", async () => {
    const p = await ensurePipeline(db, acc)
    expect(await addStage(db, [acc], p.id, "  Agendado ")).toBeNull()
    let names = (await ensurePipeline(db, acc)).stages.map((s) => s.name)
    expect(names).toEqual(["Novo", "Em conversa", "Qualificado", "Agendado", "Ganho", "Perdido"])
    const st = (await ensurePipeline(db, acc)).stages
    await moveStage(db, [acc], st[3].id, -1)
    names = (await ensurePipeline(db, acc)).stages.map((s) => s.name)
    expect(names.slice(2, 4)).toEqual(["Agendado", "Qualificado"])
    const c = await contact(db, acc, "e")
    await ensureDeal(db, c)
    expect(await deleteStage(db, [acc], st[0].id)).toBe("not_empty")
    expect(await deleteStage(db, [acc], st[1].id)).toBeNull()
    expect(await addStage(db, [acc], p.id, "")).toBe("bad_name")
  })

  it("a contact with a closed card can get a new one by hand; two open ones are refused", async () => {
    const c = await contact(db, acc, "f")
    await ensureDeal(db, c)
    expect(await openDeal(db, [acc], c, { by: "human" })).toBeNull()
    const p = await ensurePipeline(db, acc)
    const d = await deal(db, c)
    await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: p.stages[3].id, actor: { by: "human" } })
    expect(await openDeal(db, [acc], c, { by: "human" })).toBeTruthy()
    expect(await moveDeal(db, { dealId: d.id, accountIds: [acc], stageId: p.stages[0].id, actor: { by: "human" } })).toEqual({ ok: false, error: "open_elsewhere" })
    expect(await boardDeals(db, p.id)).toHaveLength(2)
  })

  it("the migration gives existing accounts a funnel and existing contacts a card, once", async () => {
    const talked = await contact(db, acc, "g")
    await db.query(`update contacts set first_message_at = now() where id = $1`, [talked])
    await contact(db, acc, "never-wrote")
    const sql = readFileSync(path.join(process.cwd(), "db", "migrations", "0020_crm_pipeline.sql"), "utf8")
    await db.exec(sql)
    await db.exec(sql)
    const deals = await db.query<{ contact_id: string }>(`select contact_id from crm_deals`)
    expect(deals.map((d) => d.contact_id)).toEqual([talked])
    expect(await db.query(`select 1 from crm_stages`)).toHaveLength(5)
    expect(await db.query(`select 1 from crm_deal_activities`)).toHaveLength(1)
  })
})
