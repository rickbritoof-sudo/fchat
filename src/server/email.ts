// E-mail sending through Resend. Rules that do not bend:
//   - the owner approves each campaign; only then does the audience freeze and the worker send
//   - audience = contacts of the campaign's account with email_status 'opted_in' (an explicit yes)
//   - every e-mail carries the consent reminder and an unsubscribe link (also List-Unsubscribe,
//     one click); unsubscribing sets email_status 'unsubscribed' and nothing is ever sent again
//   - a daily limit (default 20, owner can change it, hard ceiling 500) counts the last 24 hours
//   - the Resend key lives only in the RESEND_API_KEY environment variable, never in the database
//   - the sending address comes from the panel (app_settings) or EMAIL_FROM; without a key or an
//     address nothing is sent and the campaign waits

import type { Db } from "./db";
import { sign, verify } from "./crypto";
import { env } from "./env";

export const DEFAULT_DAILY_LIMIT = 20;
export const MAX_DAILY_LIMIT = 500;
export const BATCH_PER_CYCLE = 10;
export const DEFAULT_CONSENT =
  "Você recebe este e-mail porque nos deu permissão para enviar novidades.";

export type EmailConfig = {
  fromName: string;
  fromAddress: string;
  consentText: string;
  dailyLimit: number;
  keyPresent: boolean;
};

const KEYS = [
  "email_from_name",
  "email_from_address",
  "email_consent_text",
  "email_daily_limit",
] as const;

export const validEmail = (s: string) =>
  /^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]{2,}$/.test(s) && s.length <= 254;

export async function getEmailConfig(db: Db): Promise<EmailConfig> {
  const rows = await db.query<{ key: string; value: string }>(
    `select key, value from app_settings where key = any($1)`,
    [[...KEYS]],
  );
  const get = (k: string) => rows.find((r) => r.key === k)?.value;
  const limit = Number(get("email_daily_limit"));
  return {
    fromName: get("email_from_name") ?? "",
    fromAddress:
      get("email_from_address")?.trim() || process.env.EMAIL_FROM?.trim() || "",
    consentText: get("email_consent_text")?.trim() || DEFAULT_CONSENT,
    dailyLimit:
      Number.isFinite(limit) && limit >= 1
        ? Math.min(Math.floor(limit), MAX_DAILY_LIMIT)
        : DEFAULT_DAILY_LIMIT,
    keyPresent: !!process.env.RESEND_API_KEY?.trim(),
  };
}

export async function saveEmailConfig(
  db: Db,
  v: {
    fromName: string;
    fromAddress: string;
    consentText: string;
    dailyLimit: number;
  },
): Promise<"ok" | "bad_address" | "bad_limit"> {
  const addr = v.fromAddress.trim();
  if (addr && !validEmail(addr)) return "bad_address";
  if (
    !Number.isInteger(v.dailyLimit) ||
    v.dailyLimit < 1 ||
    v.dailyLimit > MAX_DAILY_LIMIT
  )
    return "bad_limit";
  const entries: [string, string][] = [
    [
      "email_from_name",
      v.fromName
        .trim()
        .slice(0, 80)
        .replace(/[<>"\r\n]/g, ""),
    ],
    ["email_from_address", addr],
    ["email_consent_text", v.consentText.trim().slice(0, 300)],
    ["email_daily_limit", String(v.dailyLimit)],
  ];
  for (const [k, val] of entries) {
    await db.query(
      `insert into app_settings (key, value) values ($1, $2) on conflict (key) do update set value = excluded.value, updated_at = now()`,
      [k, val],
    );
  }
  return "ok";
}

export type Campaign = {
  id: string;
  ig_account_id: string;
  username: string;
  subject: string;
  body: string;
  status: "draft" | "approved" | "sending" | "sent" | "cancelled";
  created_at: Date;
  queued: number;
  sent: number;
  failed: number;
  skipped: number;
};

export async function listCampaigns(
  db: Db,
  userId: string,
): Promise<Campaign[]> {
  return db.query<Campaign>(
    `select c.id, c.ig_account_id, a.username, c.subject, c.body, c.status, c.created_at,
            count(*) filter (where s.status = 'queued')::int queued, count(*) filter (where s.status = 'sent')::int sent,
            count(*) filter (where s.status = 'failed')::int failed, count(*) filter (where s.status = 'skipped')::int skipped
     from email_campaigns c join ig_accounts a on a.id = c.ig_account_id
     left join email_sends s on s.campaign_id = c.id
     where c.user_id = $1 group by c.id, a.username order by c.created_at desc limit 50`,
    [userId],
  );
}

export async function countAudience(
  db: Db,
  accountId: string,
): Promise<number> {
  const [r] = await db.query<{ n: number }>(
    `select count(*)::int n from contacts where ig_account_id = $1 and email_status = 'opted_in' and coalesce(btrim(email), '') <> ''`,
    [accountId],
  );
  return r.n;
}

export async function createCampaign(
  db: Db,
  userId: string,
  accountId: string,
  subject: string,
  body: string,
): Promise<
  { ok: true; id: string } | { ok: false; error: "bad_account" | "empty" }
> {
  const sub = subject
    .replace(/[\r\n]+/g, " ")
    .trim()
    .slice(0, 150);
  const text = body.trim().slice(0, 5000);
  if (!sub || !text) return { ok: false, error: "empty" };
  const [acc] = await db.query(
    `select id from ig_accounts where id = $1 and user_id = $2`,
    [accountId, userId],
  );
  if (!acc) return { ok: false, error: "bad_account" };
  const [c] = await db.query<{ id: string }>(
    `insert into email_campaigns (user_id, ig_account_id, subject, body) values ($1, $2, $3, $4) returning id`,
    [userId, accountId, sub, text],
  );
  return { ok: true, id: c.id };
}

/** The owner's approval: freezes the audience (opted-in contacts with an address) and queues the sends. */
export async function approveCampaign(
  db: Db,
  userId: string,
  id: string,
): Promise<
  | { ok: true; audience: number }
  | { ok: false; error: "not_found" | "not_draft" | "no_audience" }
> {
  const [c] = await db.query<{ status: string; ig_account_id: string }>(
    `select status, ig_account_id from email_campaigns where id = $1 and user_id = $2`,
    [id, userId],
  );
  if (!c) return { ok: false, error: "not_found" };
  if (c.status !== "draft") return { ok: false, error: "not_draft" };
  const added = await db.query(
    `insert into email_sends (campaign_id, contact_id, to_email)
     select $1, id, btrim(email) from contacts
     where ig_account_id = $2 and email_status = 'opted_in' and coalesce(btrim(email), '') <> ''
     on conflict do nothing returning id`,
    [id, c.ig_account_id],
  );
  if (added.length === 0) return { ok: false, error: "no_audience" };
  await db.query(
    `update email_campaigns set status = 'approved', approved_at = now(), updated_at = now() where id = $1`,
    [id],
  );
  return { ok: true, audience: added.length };
}

export async function cancelCampaign(
  db: Db,
  userId: string,
  id: string,
): Promise<boolean> {
  const r = await db.query(
    `update email_campaigns set status = 'cancelled', updated_at = now() where id = $1 and user_id = $2 and status in ('draft', 'approved', 'sending') returning id`,
    [id, userId],
  );
  if (r.length)
    await db.query(
      `update email_sends set status = 'skipped', error = 'cancelled' where campaign_id = $1 and status = 'queued'`,
      [id],
    );
  return r.length > 0;
}

export async function deleteDraft(
  db: Db,
  userId: string,
  id: string,
): Promise<void> {
  await db.query(
    `delete from email_campaigns where id = $1 and user_id = $2 and status = 'draft'`,
    [id, userId],
  );
}

// ---- unsubscribe -------------------------------------------------------------------------

const UNSUB_TTL_MS = 5 * 365 * 86400 * 1000;
export const unsubscribeToken = (contactId: string, secret: string) =>
  sign({ typ: "u", cid: contactId, exp: Date.now() + UNSUB_TTL_MS }, secret);

export async function unsubscribeByToken(
  db: Db,
  token: string | null | undefined,
  secret: string,
): Promise<boolean> {
  const d = verify<{ typ?: string; cid?: string; exp: number }>(
    token ?? undefined,
    secret,
  );
  if (!d || d.typ !== "u" || !d.cid) return false;
  const r = await db.query(
    `update contacts set email_status = 'unsubscribed', email_status_at = now() where id = $1 returning id`,
    [d.cid],
  );
  return r.length > 0;
}

// ---- building and sending -----------------------------------------------------------------

export function renderBody(body: string, v: { name?: string | null }): string {
  const first = (v.name ?? "").trim().split(/\s+/)[0] ?? "";
  return body.replace(/\{nome\}/gi, first);
}

export type OutgoingEmail = {
  from: string;
  to: string;
  subject: string;
  text: string;
  headers: Record<string, string>;
};

export function buildEmail(
  cfg: EmailConfig,
  c: { subject: string; body: string },
  contact: { id: string; name?: string | null; email: string },
  secret: string,
  publicUrl: string,
): OutgoingEmail {
  const link = `${publicUrl}/api/email/unsubscribe?t=${encodeURIComponent(unsubscribeToken(contact.id, secret))}`;
  const text = `${renderBody(c.body, contact)}\n\n--\n${cfg.consentText}\nPara não receber mais: ${link}\n`;
  return {
    from: cfg.fromName
      ? `${cfg.fromName} <${cfg.fromAddress}>`
      : cfg.fromAddress,
    to: contact.email,
    subject: c.subject,
    text,
    headers: {
      "List-Unsubscribe": `<${link}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}

export type Mailer = (m: OutgoingEmail) => Promise<void>;

/** Resend over HTTPS. The key comes from the environment each time and never appears in an error. */
export function resendMailer(): Mailer {
  return async (m) => {
    const key = process.env.RESEND_API_KEY?.trim();
    if (!key) throw new Error("RESEND_API_KEY is not set");
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(m),
    });
    if (!res.ok)
      throw new Error(
        `Resend ${res.status}: ${(await res.text()).replace(/\s+/g, " ").slice(0, 200)}`,
      );
  };
}

/** Sent in the last 24 hours, all campaigns together. */
async function sentLast24h(db: Db): Promise<number> {
  const [r] = await db.query<{ n: number }>(
    `select count(*)::int n from email_sends where status = 'sent' and sent_at > now() - interval '24 hours'`,
  );
  return r.n;
}

/** One worker cycle: sends what the daily limit allows, a few at a time. Returns how many went out. */
export async function runEmailQueue(d: {
  db: Db;
  mailer: Mailer;
  secret: string;
  publicUrl?: string;
  log?: (m: string, x?: unknown) => void;
}): Promise<number> {
  const open = await d.db.query<{ id: string; subject: string; body: string }>(
    `select id, subject, body from email_campaigns where status in ('approved', 'sending') order by approved_at limit 5`,
  );
  if (open.length === 0) return 0;
  const cfg = await getEmailConfig(d.db);
  if (!cfg.keyPresent || !validEmail(cfg.fromAddress)) return 0;
  let room = Math.min(
    BATCH_PER_CYCLE,
    cfg.dailyLimit - (await sentLast24h(d.db)),
  );
  let sent = 0;
  for (const c of open) {
    while (room > 0) {
      const rows = await d.db.query<{
        id: string;
        contact_id: string;
        to_email: string;
        name: string | null;
        status: string;
      }>(
        `select s.id, s.contact_id, s.to_email, ct.name, ct.email_status status
       from email_sends s join contacts ct on ct.id = s.contact_id
       where s.campaign_id = $1 and s.status = 'queued' order by s.id limit $2`,
        [c.id, room],
      );
      for (const r of rows) {
        if (r.status !== "opted_in") {
          await d.db.query(
            `update email_sends set status = 'skipped', error = $2 where id = $1`,
            [r.id, `contact is ${r.status}`],
          );
          continue;
        }
        await d.db.query(
          `update email_campaigns set status = 'sending', updated_at = now() where id = $1 and status = 'approved'`,
          [c.id],
        );
        try {
          await d.mailer(
            buildEmail(
              cfg,
              c,
              { id: r.contact_id, name: r.name, email: r.to_email },
              d.secret,
              d.publicUrl ?? env.publicUrl(),
            ),
          );
          await d.db.query(
            `update email_sends set status = 'sent', sent_at = now() where id = $1`,
            [r.id],
          );
          sent++;
          room--;
        } catch (e) {
          await d.db.query(
            `update email_sends set status = 'failed', error = $2 where id = $1`,
            [r.id, String(e).slice(0, 300)],
          );
          d.log?.("email failed", String(e).slice(0, 200));
        }
      }
      if (rows.length === 0) break;
    }
    const [left] = await d.db.query<{ n: number }>(
      `select count(*)::int n from email_sends where campaign_id = $1 and status = 'queued'`,
      [c.id],
    );
    if (left.n === 0)
      await d.db.query(
        `update email_campaigns set status = 'sent', updated_at = now() where id = $1 and status in ('approved', 'sending')`,
        [c.id],
      );
  }
  return sent;
}
