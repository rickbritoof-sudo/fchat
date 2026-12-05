"use server";

import { refresh } from "next/cache";
import { getDb } from "@/server/db";
import { getActionT } from "@/server/i18n";
import { requireUser } from "@/server/session";
import {
  approveCampaign,
  cancelCampaign,
  createCampaign,
  deleteDraft,
  saveEmailConfig,
} from "@/server/email";

export type EmailState = { ok?: boolean; error?: string };

export async function saveConfig(
  _p: EmailState,
  form: FormData,
): Promise<EmailState> {
  await requireUser();
  const t = (await getActionT()).t.email;
  const r = await saveEmailConfig(await getDb(), {
    fromName: String(form.get("fromName") ?? ""),
    fromAddress: String(form.get("fromAddress") ?? ""),
    consentText: String(form.get("consentText") ?? ""),
    dailyLimit: Number(form.get("dailyLimit")),
  });
  refresh();
  return r === "ok"
    ? { ok: true }
    : { error: r === "bad_address" ? t.errAddress : t.errLimit };
}

export async function newCampaign(
  _p: EmailState,
  form: FormData,
): Promise<EmailState> {
  const user = await requireUser();
  const t = (await getActionT()).t.email;
  const r = await createCampaign(
    await getDb(),
    user.id,
    String(form.get("account") ?? ""),
    String(form.get("subject") ?? ""),
    String(form.get("body") ?? ""),
  );
  refresh();
  return r.ok
    ? { ok: true }
    : { error: r.error === "empty" ? t.errEmpty : t.errAccount };
}

/** Approve is the owner's click only: no API route reaches it. */
export async function approve(id: string): Promise<EmailState> {
  const user = await requireUser();
  const r = await approveCampaign(
    await getDb(),
    user.id,
    String(id).slice(0, 40),
  );
  refresh();
  return r.ok
    ? { ok: true }
    : { error: (await getActionT()).t.email.errApprove };
}

export async function cancel(id: string): Promise<EmailState> {
  const user = await requireUser();
  await cancelCampaign(await getDb(), user.id, String(id).slice(0, 40));
  refresh();
  return { ok: true };
}

export async function removeDraft(id: string): Promise<EmailState> {
  const user = await requireUser();
  await deleteDraft(await getDb(), user.id, String(id).slice(0, 40));
  refresh();
  return { ok: true };
}
