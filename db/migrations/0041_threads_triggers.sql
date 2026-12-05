-- Keyword triggers for Threads (phase 6b). A reply under one of the account's posts that has a
-- keyword gets a PUBLIC reply with the owner's text (usually with the link): the Threads API
-- has no direct messages. A trigger only works after the owner approved it; changing it takes
-- the approval away. Additive.
create table if not exists threads_triggers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  ig_account_id uuid not null references ig_accounts(id) on delete cascade,
  name text not null,
  keywords_include text[] not null default '{}',
  keywords_exclude text[] not null default '{}',
  post_scope text not null default 'all' check (post_scope in ('all', 'specific')),
  media_ids text[] not null default '{}',
  reply_text text not null,
  is_active boolean not null default false,
  approved_by text,
  approved_at timestamptz,
  created_by text not null default 'panel' check (created_by in ('panel', 'coordinator')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (post_scope = 'all' or cardinality(media_ids) > 0),
  check (not is_active or approved_at is not null)
);
create index if not exists threads_triggers_account on threads_triggers (ig_account_id, is_active);

alter table threads_replies add column if not exists trigger_id uuid references threads_triggers(id) on delete set null;
alter table threads_replies add column if not exists public_reply_id text;
alter table threads_replies add column if not exists answered_at timestamptz;
-- one public answer per person, per post, per trigger
create unique index if not exists threads_replies_once on threads_replies (ig_account_id, trigger_id, root_post_id, lower(username)) where trigger_id is not null and status in ('matched', 'replied');
