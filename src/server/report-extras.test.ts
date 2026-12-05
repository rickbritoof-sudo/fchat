import { beforeEach, describe, expect, it } from "vitest"
import { openDb, type Db } from "./db"
import { ownerReport } from "./owner-report"
import { changePct, previousPeriod, reportCsv, topPosts } from "./report-extras"

describe("report extras", () => {
  it("the previous period has the same length and ends where this one starts", () => {
    const p = { from: new Date("2026-12-01T03:00:00Z"), to: new Date("2026-12-08T03:00:00Z") }
    const q = previousPeriod(p)
    expect(q.to).toEqual(p.from)
    expect(q.to.getTime() - q.from.getTime()).toBe(p.to.getTime() - p.from.getTime())
  })

  it("change in percent, null with nothing before", () => {
    expect(changePct(15, 10)).toBe(50)
    expect(changePct(5, 10)).toBe(-50)
    expect(changePct(5, 0)).toBeNull()
  })

  describe("with data", () => {
    let db: Db
    let a: string
    let b: string
    beforeEach(async () => {
      db = await openDb({ pgliteDir: "memory://", url: "" })
      const u = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`))[0].id
      const acc = async (ig: string) =>
        (await db.query<{ id: string }>(
          `insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, $2, $2, 'x', now() + interval '30 days') returning id`,
          [u, ig],
        ))[0].id
      a = await acc("1")
      b = await acc("2")
    })

    it("top posts: only first contacts inside the period and the account, most people first", async () => {
      const ins = (acct: string, igsid: string, post: string, when: string, email: string | null = null) =>
        db.query(`insert into contacts (ig_account_id, igsid, source_post_id, first_message_at, email) values ($1, $2, $3, $4::timestamptz, $5)`, [acct, igsid, post, when, email])
      await ins(a, "1", "m1", "2026-12-03T12:00:00Z")
      await ins(a, "2", "m1", "2026-12-04T12:00:00Z", "x@y.z")
      await ins(a, "3", "m2", "2026-12-04T12:00:00Z")
      await ins(a, "4", "m2", "2026-11-01T12:00:00Z") // before the period
      await ins(b, "5", "m1", "2026-12-04T12:00:00Z") // another account
      const top = await topPosts(db, a, { from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-08T00:00:00Z") })
      expect(top).toEqual([
        { mediaId: "m1", contacts: 2, leads: 1 },
        { mediaId: "m2", contacts: 1, leads: 0 },
      ])
    })

    it("the CSV has the metrics, the comparison and safe cells", async () => {
      const period = { from: new Date("2026-12-01T00:00:00Z"), to: new Date("2026-12-08T00:00:00Z") }
      const now = (await ownerReport(db, (await db.query<{ user_id: string }>(`select user_id from ig_accounts where id = $1`, [a]))[0].user_id, period, a)).accounts[0]
      const csv = reportCsv({ ...now, comments: 12, newContacts: { total: 4, bySource: { instagram_comment: 3, "=evil()": 1 } } }, { ...now, comments: 10 }, [{ mediaId: "m1", contacts: 2, leads: 1 }], { comments: "Comentários", newContacts: "Novos contatos", origin_instagram_comment: "Comentário no Instagram" })
      const lines = csv.trim().split("\n")
      expect(lines[0]).toBe("metric,value,previous_period,change_pct")
      expect(lines).toContain("Comentários,12,10,20")
      expect(lines.some((l) => l.startsWith("Novos contatos / Comentário no Instagram,3,"))).toBe(true)
      // an origin we do not know is printed as it is, after the metric name, so no cell starts with a formula sign
      expect(lines.some((l) => l.startsWith("Novos contatos / =evil(),1,"))).toBe(true)
    })
  })
})
