-- Answer any reply on Threads (phase 6c): a short, human answer from the account's AI agent, in
-- PUBLIC (the Threads API has no direct messages). Per account, born OFF; only the owner's yes
-- turns it on. Additive.
create table if not exists threads_auto_reply (
  ig_account_id uuid primary key references ig_accounts(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  enabled boolean not null default false,
  approved_by text,
  approved_at timestamptz,
  updated_at timestamptz not null default now(),
  check (not enabled or approved_at is not null)
);

alter table threads_replies drop constraint if exists threads_replies_status_check;
alter table threads_replies add constraint threads_replies_status_check check (status in ('new', 'ignored', 'matched', 'replied', 'failed', 'queued', 'sending'));
alter table threads_replies add column if not exists auto_due_at timestamptz;
alter table threads_replies add column if not exists auto_text text;
-- one automatic answer per person per post
create unique index if not exists threads_replies_auto_once on threads_replies (ig_account_id, root_post_id, lower(username)) where auto_due_at is not null and status in ('queued', 'sending', 'replied');
