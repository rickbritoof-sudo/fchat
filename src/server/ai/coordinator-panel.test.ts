import { randomBytes } from "node:crypto"
import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "../db"
import { encrypt } from "../crypto"
import { coordinatorOverview } from "../coordinator-panel"
import { firstAgentId } from "./agents"

describe("coordinator panel data", () => {
  let db: Db
  let userId: string
  let agentId: string
  let contactId: string

  beforeEach(async () => {
    db = await openDb({ pgliteDir: "memory://", url: "" })
    const [u] = await db.query<{ id: string }>(`insert into users (email, password_hash) values ('dona@x.com', 'x') returning id`)
    userId = u.id
    agentId = await firstAgentId(db, userId)
    const [acc] = await db.query<{ id: string }>(
      `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at)
       values ($1, '1784', 'clinica', $2, now() + interval '60 days') returning id`,
      [userId, encrypt("tok", randomBytes(32).toString("base64"))],
    )
    ;[{ id: contactId }] = await db.query<{ id: string }>(`insert into contacts (ig_account_id, igsid, username) values ($1, 'u1', 'maria') returning id`, [acc.id])
  })

  it("only says whether the secret is set", async () => {
    expect((await coordinatorOverview(db, userId, true)).configured).toBe(true)
    expect((await coordinatorOverview(db, userId, false)).configured).toBe(false)
  })

  it("lists only unapproved drafts that the coordinator proposed", async () => {
    await db.query(
      `insert into ai_lessons (user_id, agent_id, kind, answer, enabled, source) values
         ($1, $2, 'rule', 'rascunho', false, 'coordinator'),
         ($1, $2, 'rule', 'aprovada', true, 'coordinator'),
         ($1, $2, 'rule', 'manual desligada', false, 'manual')`,
      [userId, agentId],
    )
    const o = await coordinatorOverview(db, userId, true)
    expect(o.drafts.map((d) => d.answer)).toEqual(["rascunho"])
  })

  it("lists only the coordinator's notes, newest first, with the contact", async () => {
    await db.query(
      `insert into messages (contact_id, direction, kind, body, sent_by, created_at) values
         ($1, 'out', 'note', '{"text":"antiga","by":"coordinator"}', 'bot', now() - interval '2 hours'),
         ($1, 'out', 'note', '{"text":"nova","by":"coordinator"}', 'bot', now()),
         ($1, 'out', 'note', '{"text":"da equipe"}', 'human', now())`,
      [contactId],
    )
    const o = await coordinatorOverview(db, userId, true)
    expect(o.notes.map((n) => n.text)).toEqual(["nova", "antiga"])
    expect(o.notes[0].contact).toBe("@maria")
  })

  it("spend of today and of the month", async () => {
    await db.query(`insert into ai_usage (user_id, source, model, cost_usd) values ($1, 'dm', 'm', 0.25)`, [userId])
    await db.query(`insert into ai_usage (user_id, source, model, cost_usd, created_at) values ($1, 'dm', 'm', 1, now() - interval '3 days')`, [userId])
    const o = await coordinatorOverview(db, userId, true)
    expect(o.spendTodayUsd).toBeCloseTo(0.25)
    expect(o.spendMonthUsd).toBeGreaterThanOrEqual(0.25)
    expect(o.monthlyBudgetUsd).toBe(10)
  })
})
