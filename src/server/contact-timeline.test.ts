import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { contactFicha } from "./contact-timeline"
import { ensureDeal, ensurePipeline, moveDeal } from "./crm"

describe("contact ficha", () => {
  let db: Db
  let accountId: string
  let contactId: string
  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`)
    const [a] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, '1', 'clinica', 'x', now() + interval '30 days') returning id`,
      [u.id],
    )
    accountId = a.id
    const [c] = await db.query<{ id: string }>(
      `insert into contacts (ig_account_id, igsid, source_channel, source_keyword) values ($1, 'p1', 'instagram_comment', 'guia') returning id`,
      [accountId],
    )
    contactId = c.id
  })

  it("is empty for a contact that does not exist", async () => {
    const f = await contactFicha(db, "00000000-0000-0000-0000-000000000000")
    expect(f.events).toEqual([])
    expect(f.stage).toBeNull()
  })

  it("gathers comments, automation steps, funnel moves and handoff, newest first", async () => {
    const [auto] = await db.query<{ id: string }>(`insert into automations (ig_account_id, name, kind, template, status) values ($1, 'Guia', 'quick', 'comment_dm', 'live') returning id`, [accountId])
    await db.query(
      `insert into comment_events (ig_account_id, comment_id, media_id, igsid, text, commented_at, contact_id) values ($1, 'c1', 'm1', 'p1', 'quero o guia', now() - interval '3 hours', $2)`,
      [accountId, contactId],
    )
    await db.query(`insert into automation_events (automation_id, contact_id, step, created_at) values ($1, $2, 'dm_sent', now() - interval '2 hours')`, [auto.id, contactId])
    await db.query(`insert into automation_events (automation_id, contact_id, step, created_at) values ($1, $2, 'lead_captured', now() - interval '1 hour')`, [auto.id, contactId])
    await ensureDeal(db, contactId)
    const p = await ensurePipeline(db, accountId)
    const [deal] = await db.query<{ id: string }>(`select id from crm_deals where contact_id = $1`, [contactId])
    const q = p.stages.find((s) => s.name === "Qualificado")!
    await moveDeal(db, { dealId: deal.id, accountIds: [accountId], stageId: q.id, actor: { by: "human" } })
    await db.query(`update contacts set ai_handoff_at = now(), ai_handoff_reason = 'button' where id = $1`, [contactId])
    await db.query(`insert into messages (contact_id, direction, kind, body) values ($1, 'in', 'text', '{}'), ($1, 'out', 'text', '{}')`, [contactId])

    const f = await contactFicha(db, contactId)
    expect(f.stage).toMatchObject({ name: "Qualificado", kind: "open" })
    expect(f.origin).toMatchObject({ channel: "instagram_comment", keyword: "guia" })
    expect(f.messages).toMatchObject({ total: 2, inbound: 1 })
    const types = f.events.map((e) => (e.type === "step" ? e.step : e.type === "deal" ? `deal:${e.kind}` : e.type))
    expect(types).toContain("comment")
    expect(types).toContain("dm_sent")
    expect(types).toContain("lead_captured")
    expect(types).toContain("deal:moved")
    expect(types).toContain("deal:created")
    expect(types).toContain("handoff")
    const times = f.events.map((e) => e.at.getTime())
    expect([...times].sort((a, b) => b - a)).toEqual(times)
    const moved = f.events.find((e) => e.type === "deal" && e.kind === "moved")
    expect(moved).toMatchObject({ from: "Novo", to: "Qualificado", by: "human" })
  })
})
