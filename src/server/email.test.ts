import { beforeEach, describe, expect, it, vi } from "vitest"
import { openDb, type Db } from "./db"
import { approveCampaign, buildEmail, cancelCampaign, createCampaign, getEmailConfig, runEmailQueue, saveEmailConfig, unsubscribeByToken, unsubscribeToken, type OutgoingEmail } from "./email"

describe("e-mail campaigns", () => {
  let db: Db
  let userId: string
  let acc: string
  const SECRET = "s3cret"
  const contact = async (n: string, status: string, email: string | null = `${n}@x.com`) =>
    (
      await db.query<{ id: string }>(
        `insert into contacts (ig_account_id, igsid, name, email, email_status) values ($1, $2, $3, $4, $5) returning id`,
        [acc, n, `${n} Silva`, email, status],
      )
    )[0].id
  beforeEach(async () => {
    process.env.RESEND_API_KEY = "re_test"
    db = await openDb({ pgliteDir: "memory://", url: "" })
    userId = (await db.query<{ id: string }>(`insert into users (email, password_hash) values ('a@b.c', 'x') returning id`))[0].id
    acc = (await db.query<{ id: string }>(`insert into ig_accounts (user_id, ig_user_id, username, access_token_enc, token_expires_at) values ($1, '1', 'c', 'x', now() + interval '30 days') returning id`, [userId]))[0].id
    await saveEmailConfig(db, { fromName: "Clínica", fromAddress: "oi@sares.com.br", consentText: "", dailyLimit: 3 })
  })

  it("validates the settings", async () => {
    expect(await saveEmailConfig(db, { fromName: "", fromAddress: "nope", consentText: "", dailyLimit: 5 })).toBe("bad_address")
    expect(await saveEmailConfig(db, { fromName: "", fromAddress: "", consentText: "", dailyLimit: 0 })).toBe("bad_limit")
    const c = await getEmailConfig(db)
    expect(c).toMatchObject({ fromAddress: "oi@sares.com.br", dailyLimit: 3, keyPresent: true })
    expect(c.consentText).toContain("permissão")
  })

  it("approval freezes only opted-in contacts with an address; only the owner's account", async () => {
    await contact("a", "opted_in")
    await contact("b", "captured")
    await contact("c", "declined")
    await contact("d", "unsubscribed")
    const made = await createCampaign(db, userId, acc, "Oi", "Olá {nome}")
    expect(made.ok).toBe(true)
    if (!made.ok) return
    expect(await createCampaign(db, userId, "00000000-0000-0000-0000-000000000000", "x", "y")).toEqual({ ok: false, error: "bad_account" })
    expect(await approveCampaign(db, userId, made.id)).toEqual({ ok: true, audience: 1 })
    expect(await approveCampaign(db, userId, made.id)).toEqual({ ok: false, error: "not_draft" })
  })

  it("sends within the daily limit, with unsubscribe, skipping who unsubscribed after approval", async () => {
    for (const n of ["a", "b", "c", "d", "e"]) await contact(n, "opted_in")
    const made = await createCampaign(db, userId, acc, "Oi", "Olá {nome}")
    if (!made.ok) throw new Error()
    await approveCampaign(db, userId, made.id)
    await db.query(`update contacts set email_status = 'unsubscribed' where igsid = 'e'`)
    const out: OutgoingEmail[] = []
    const mailer = vi.fn(async (m: OutgoingEmail) => void out.push(m))
    expect(await runEmailQueue({ db, mailer, secret: SECRET, publicUrl: "https://p.test" })).toBe(3)
    expect(await runEmailQueue({ db, mailer, secret: SECRET, publicUrl: "https://p.test" })).toBe(0) // limit 3 per 24h
    expect(out).toHaveLength(3)
    expect(out[0].text).toMatch(/Olá [a-d]\b/) // send order inside a campaign is not guaranteed (random ids)
    expect(out[0].text).toContain("https://p.test/api/email/unsubscribe?t=")
    expect(out[0].headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click")
    expect(out[0].from).toBe("Clínica <oi@sares.com.br>")
    await saveEmailConfig(db, { fromName: "", fromAddress: "oi@sares.com.br", consentText: "", dailyLimit: 10 })
    expect(await runEmailQueue({ db, mailer, secret: SECRET })).toBe(1)
    const [c] = await db.query<{ status: string }>(`select status from email_campaigns where id = $1`, [made.id])
    expect(c.status).toBe("sent")
    expect(out.map((m) => m.to)).not.toContain("e@x.com")
  })

  it("sends nothing without the key or the address, and not after cancelling", async () => {
    await contact("a", "opted_in")
    const made = await createCampaign(db, userId, acc, "Oi", "x")
    if (!made.ok) throw new Error()
    await approveCampaign(db, userId, made.id)
    const mailer = vi.fn(async () => {})
    delete process.env.RESEND_API_KEY
    expect(await runEmailQueue({ db, mailer, secret: SECRET })).toBe(0)
    process.env.RESEND_API_KEY = "re_test"
    expect(await cancelCampaign(db, userId, made.id)).toBe(true)
    expect(await runEmailQueue({ db, mailer, secret: SECRET })).toBe(0)
    expect(mailer).not.toHaveBeenCalled()
  })

  it("a failed send is recorded and the queue goes on", async () => {
    await contact("a", "opted_in")
    const made = await createCampaign(db, userId, acc, "Oi", "x")
    if (!made.ok) throw new Error()
    await approveCampaign(db, userId, made.id)
    const mailer = async () => {
      throw new Error("boom")
    }
    expect(await runEmailQueue({ db, mailer, secret: SECRET })).toBe(0)
    const [s] = await db.query<{ status: string }>(`select status from email_sends`)
    expect(s.status).toBe("failed")
  })

  it("the unsubscribe token works once signed, never with another secret", async () => {
    const id = await contact("a", "opted_in")
    expect(await unsubscribeByToken(db, unsubscribeToken(id, "other"), SECRET)).toBe(false)
    expect(await unsubscribeByToken(db, "junk", SECRET)).toBe(false)
    expect(await unsubscribeByToken(db, unsubscribeToken(id, SECRET), SECRET)).toBe(true)
    const [c] = await db.query<{ email_status: string }>(`select email_status from contacts where id = $1`, [id])
    expect(c.email_status).toBe("unsubscribed")
    const m = buildEmail(await getEmailConfig(db), { subject: "s", body: "b" }, { id, email: "a@x.com" }, SECRET, "https://p")
    expect(m.text).toContain("Para não receber mais")
  })
})
