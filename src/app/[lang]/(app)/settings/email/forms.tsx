"use client";

import { useActionState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useT } from "@/components/i18n";
import {
  approve,
  cancel,
  newCampaign,
  removeDraft,
  saveConfig,
  type EmailState,
} from "./actions";

const Status = ({ s }: { s: EmailState }) =>
  s.error ? (
    <p role="alert" className="text-sm text-destructive">
      {s.error}
    </p>
  ) : null;

export function ConfigForm(p: {
  fromName: string;
  fromAddress: string;
  consentText: string;
  dailyLimit: number;
}) {
  const { t } = useT();
  const [s, action, pending] = useActionState<EmailState, FormData>(
    saveConfig,
    {},
  );
  const e = t.email;
  return (
    <form
      action={action}
      className="grid gap-4 rounded-md bg-card p-4 shadow-card sm:p-5"
    >
      <label className="grid gap-1.5 text-sm font-medium">
        {e.fromName}
        <Input name="fromName" defaultValue={p.fromName} maxLength={80} />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        {e.fromAddress}
        <Input
          name="fromAddress"
          type="email"
          defaultValue={p.fromAddress}
          maxLength={254}
          placeholder="contato@seudominio.com.br"
        />
        <span className="text-xs font-normal text-muted-foreground">
          {e.fromHint}
        </span>
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        {e.consentText}
        <Textarea
          name="consentText"
          rows={2}
          defaultValue={p.consentText}
          maxLength={300}
        />
        <span className="text-xs font-normal text-muted-foreground">
          {e.consentHint}
        </span>
      </label>
      <label className="grid gap-1.5 text-sm font-medium sm:max-w-40">
        {e.dailyLimit}
        <Input
          name="dailyLimit"
          type="number"
          min={1}
          max={500}
          defaultValue={p.dailyLimit}
        />
        <span className="text-xs font-normal text-muted-foreground">
          {e.dailyHint}
        </span>
      </label>
      <Status s={s} />
      <div className="flex items-center gap-3">
        <Button type="submit" loading={pending}>
          {e.save}
        </Button>
        {s.ok && (
          <span role="status" className="text-sm text-success">
            {e.saved}
          </span>
        )}
      </div>
    </form>
  );
}

export function CampaignForm({
  accounts,
}: {
  accounts: { id: string; username: string; audience: number }[];
}) {
  const { t } = useT();
  const [s, action, pending] = useActionState<EmailState, FormData>(
    newCampaign,
    {},
  );
  const e = t.email;
  return (
    <form
      action={action}
      className="grid gap-4 rounded-md bg-card p-4 shadow-card sm:p-5"
    >
      <h2 className="font-medium">{e.newCampaign}</h2>
      <label className="grid gap-1.5 text-sm font-medium sm:max-w-72">
        {e.account}
        <select
          name="account"
          className="h-9 rounded-md border bg-background px-2 text-sm"
        >
          {accounts.map((a) => (
            <option key={a.id} value={a.id}>
              @{a.username} ({a.audience})
            </option>
          ))}
        </select>
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        {e.subject}
        <Input name="subject" maxLength={150} required />
      </label>
      <label className="grid gap-1.5 text-sm font-medium">
        {e.body}
        <Textarea name="body" rows={6} maxLength={5000} required />
        <span className="text-xs font-normal text-muted-foreground">
          {e.bodyHint}
        </span>
      </label>
      <Status s={s} />
      <div>
        <Button type="submit" loading={pending}>
          {e.create}
        </Button>
      </div>
    </form>
  );
}

export function CampaignButtons({
  id,
  status,
}: {
  id: string;
  status: string;
}) {
  const { t } = useT();
  const [pending, start] = useTransition();
  const [s, run] = useActionState<EmailState, () => Promise<EmailState>>(
    async (_p, fn) => fn(),
    {},
  );
  const go = (fn: () => Promise<EmailState>) => start(() => run(fn));
  return (
    <div className="flex flex-wrap items-center gap-2">
      {status === "draft" && (
        <>
          <Button
            size="sm"
            loading={pending}
            onClick={() => go(() => approve(id))}
          >
            {t.email.approve}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={pending}
            onClick={() => go(() => removeDraft(id))}
          >
            {t.email.remove}
          </Button>
        </>
      )}
      {(status === "approved" || status === "sending") && (
        <Button
          size="sm"
          variant="outline"
          loading={pending}
          onClick={() => go(() => cancel(id))}
        >
          {t.email.cancel}
        </Button>
      )}
      <Status s={s} />
    </div>
  );
}
