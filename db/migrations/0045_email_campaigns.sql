-- E-mail sending (Resend). The owner writes a campaign for one connected account and approves it;
-- approval freezes the audience: only contacts of that account who agreed to receive e-mails
-- (email_status = 'opted_in') at that moment. The worker sends a few per cycle, never above the
-- daily limit, and skips anyone who unsubscribed in the meantime.
create table if not exists email_campaigns (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  ig_account_id uuid not null references ig_accounts(id) on delete cascade,
  subject text not null,
  body text not null,
  status text not null default 'draft' check (status in ('draft', 'approved', 'sending', 'sent', 'cancelled')),
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists email_campaigns_user on email_campaigns (user_id, created_at desc);

create table if not exists email_sends (
  id uuid primary key default gen_random_uuid(),
  campaign_id uuid not null references email_campaigns(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  to_email text not null,
  status text not null default 'queued' check (status in ('queued', 'sent', 'failed', 'skipped')),
  error text,
  sent_at timestamptz,
  unique (campaign_id, contact_id)
);
create index if not exists email_sends_queue on email_sends (campaign_id, status);
create index if not exists email_sends_sent_at on email_sends (sent_at) where status = 'sent';
