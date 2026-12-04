import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { encrypt } from "./crypto"
import { ensurePipeline, moveDeal, openDeal } from "./crm"
import { ownerReport, periodOf, REPORT_TZ } from "./owner-report"

const KEY = randomBytes(32).toString("base64")

describe("owner report", () => {
  let db: Db
  let userId: string
  let a1: string
  let a2: string

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('d@x.com', 'x') returning id`)
    userId = u.id
    const acc = async (ig: string, name: string) =>
      (
        await db.query<{ id: string }>(
          `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
           values ($1, $2, $3, $4, now() + interval '60 days') returning id`,
          [userId, ig, name, encrypt("t", KEY)],
        )
      )[0].id
    a1 = await acc("ig-1", "saresclass")
    a2 = await acc("ig-2", "outra")
  })

  const contact = async (acc: string, igsid: string, source: string | null) =>
    (
      await db.query<{ id: string }>(
        `insert into contacts (ig_account_id, igsid, source_channel, first_message_at) values ($1, $2, $3, now()) returning id`,
        [acc, igsid, source],
      )
    )[0].id

  async function automation(acc: string) {
    const [a] = await db.query<{ id: string }>(`insert into automations (ig_account_id, name, status) values ($1, 'A', 'live') returning id`, [acc])
    return a.id
  }

  it("counts each account apart, only from the data", async () => {
    const c1 = await contact(a1, "u1", "instagram_comment")
    const c2 = await contact(a1, "u2", "instagram_dm")
    const c3 = await contact(a2, "u3", "instagram_comment")
    // conversations: people who wrote in the DM
    await db.query(`insert into messages (contact_id, direction, kind, body) values ($1, 'in', 'text', '{}'), ($1, 'in', 'text', '{}'), ($2, 'out', 'text', '{}')`, [c1, c2])
    await db.query(`insert into messages (contact_id, direction, kind, body) values ($1, 'in', 'text', '{}')`, [c3])
    // comments
    await db.query(
      `insert into comment_events (ig_account_id, comment_id, media_id, igsid, text, commented_at) values ($1, 'k1', 'm', 'u1', 'oi', now()), ($2, 'k2', 'm', 'u3', 'oi', now())`,
      [a1, a2],
    )
    // a lead in a flow, twice for the same person: counted once
    const au = await automation(a1)
    await db.query(
      `insert into automation_events (automation_id, contact_id, step) values ($1, $2, 'triggered'), ($1, $2, 'lead_captured'), ($1, $2, 'lead_captured'), ($1, $2, 'link_sent')`,
      [au, c1],
    )
    // handoffs and AI spend
    await db.query(`update contacts set ai_mode = 'human', ai_handoff_reason = 'lead_incomplete', ai_handoff_at = now() where id = $1`, [c2])
    await db.query(`update contacts set ai_mode = 'human', ai_handoff_reason = 'button', ai_handoff_at = now() where id = $1`, [c3])
    await db.query(`insert into ai_usage (user_id, contact_id, source, cost_usd) values ($1, $2, 'dm', 0.25), ($1, $3, 'dm', 1), ($1, null, 'simulator', 0.1)`, [userId, c1, c3])
    // funnel: one card won in the period
    const p = await ensurePipeline(db, a1)
    const deal = await openDeal(db, [a1], c1, { by: "human" })
    const won = p.stages.find((s) => s.kind === "won")!
    await moveDeal(db, { dealId: deal!, accountIds: [a1], stageId: won.id, actor: { by: "human" } })
    await openDeal(db, [a1], c2, { by: "human" })

    const r = await ownerReport(db, userId, await periodOf(db, 1, REPORT_TZ))
    const one = r.accounts.find((x) => x.accountId === a1)!
    const two = r.accounts.find((x) => x.accountId === a2)!
    expect(one).toMatchObject({
      conversations: 1,
      comments: 1,
      newContacts: { total: 2, bySource: { instagram_comment: 1, instagram_dm: 1 } },
      leads: { total: 1, bySource: { instagram_comment: 1 } },
      automations: { triggered: 1, lead_captured: 2, link_sent: 0 + 1, dm_sent: 0, link_clicked: 0 },
      handoffs: { total: 1, byReason: { lead_incomplete: 1 } },
      aiSpendUsd: 0.25,
    })
    expect(one.funnel.won).toBe(1)
    expect(one.funnel.moved).toBe(1)
    expect(one.funnel.stages.find((s) => s.kind === "open" && s.open === 1)).toBeTruthy()
    expect(two).toMatchObject({ conversations: 1, comments: 1, leads: { total: 0 }, handoffs: { byReason: { button: 1 } }, aiSpendUsd: 1 })
    expect(two.funnel.stages).toEqual([])
    expect(r.aiSpendWithoutAccountUsd).toBeCloseTo(0.1)

    // one account only
    const only = await ownerReport(db, userId, await periodOf(db, 7, REPORT_TZ), a2)
    expect(only.accounts.map((x) => x.accountId)).toEqual([a2])
  })

  it("another owner's account is never reported, and old data stays out of the period", async () => {
    const c1 = await contact(a1, "u1", "manual")
    await db.query(`update contacts set first_message_at = now() - interval '40 days' where id = $1`, [c1])
    await db.query(`insert into messages (contact_id, direction, kind, body, created_at) values ($1, 'in', 'text', '{}', now() - interval '40 days')`, [c1])
    const r = await ownerReport(db, userId, await periodOf(db, 30, REPORT_TZ), a1)
    expect(r.accounts[0]).toMatchObject({ conversations: 0, newContacts: { total: 0 } })
    const [o] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('o@x.com', 'x') returning id`)
    expect((await ownerReport(db, o.id, await periodOf(db, 30, REPORT_TZ), a1)).accounts).toEqual([])
  })
})
