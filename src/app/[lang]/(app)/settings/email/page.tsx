import { Suspense } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { MailIcon } from "lucide-react";
import { Banner, EmptyState } from "@/components/mc/feedback";
import { Page, PageHeader } from "@/components/mc/page-header";
import { fmt } from "@/lib/i18n/locale";
import { getDb } from "@/server/db";
import { countAudience, getEmailConfig, listCampaigns } from "@/server/email";
import { getT, pageTitle } from "@/server/i18n";
import { requireUser } from "@/server/session";
import { CampaignButtons, CampaignForm, ConfigForm } from "./forms";

export const generateMetadata = pageTitle((t) => t.email.title);

async function Content() {
  const [user, { t }] = await Promise.all([requireUser(), getT()]);
  const e = t.email;
  const db = await getDb();
  const [cfg, campaigns, accs] = await Promise.all([
    getEmailConfig(db),
    listCampaigns(db, user.id),
    db.query<{ id: string; username: string }>(
      `select id, username from ig_accounts where user_id = $1 order by username`,
      [user.id],
    ),
  ]);
  const accounts = await Promise.all(
    accs.map(async (a) => ({ ...a, audience: await countAudience(db, a.id) })),
  );
  return (
    <>
      <section className="grid gap-3 md:max-w-2xl" aria-labelledby="cfg">
        <h2 id="cfg" className="font-medium">
          {e.setupTitle}
        </h2>
        <Banner
          tone={cfg.keyPresent ? "success" : "warning"}
          title={cfg.keyPresent ? e.keyOk : e.keyMissing}
        />
        <ConfigForm
          fromName={cfg.fromName}
          fromAddress={cfg.fromAddress}
          consentText={cfg.consentText}
          dailyLimit={cfg.dailyLimit}
        />
      </section>
      <section className="grid gap-3 md:max-w-2xl" aria-labelledby="camp">
        <h2 id="camp" className="font-medium">
          {e.campaignsTitle}
        </h2>
        {accounts.length > 0 ? (
          <CampaignForm accounts={accounts} />
        ) : (
          <p className="text-sm text-muted-foreground">{e.noAccounts}</p>
        )}
        {campaigns.length === 0 ? (
          <EmptyState
            icon={MailIcon}
            title={e.noCampaigns}
            description={e.noCampaignsText}
          />
        ) : (
          <ul className="grid gap-2">
            {campaigns.map((c) => (
              <li
                key={c.id}
                className="grid gap-2 rounded-md bg-card p-4 shadow-card"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {c.subject}
                  </span>
                  <span className="rounded-full bg-muted px-2.5 py-0.5 text-xs font-medium">
                    {(e as Record<string, string>)[`status_${c.status}`]}
                  </span>
                </div>
                <span className="text-xs text-muted-foreground">
                  @{c.username} ·{" "}
                  {fmt(e.progress, {
                    sent: c.sent,
                    queued: c.queued,
                    failed: c.failed,
                    skipped: c.skipped,
                  })}
                </span>
                <CampaignButtons id={c.id} status={c.status} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}

export default async function EmailPage() {
  const { t } = await getT();
  return (
    <Page>
      <PageHeader title={t.email.title} description={t.email.description} />
      <Suspense fallback={<Skeleton className="h-48 bg-muted" />}>
        <Content />
      </Suspense>
    </Page>
  );
}
