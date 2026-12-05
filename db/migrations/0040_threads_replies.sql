-- Replies people leave under a Threads account's posts. They arrive by webhook ("replies") or by
-- reading the conversations of recent posts (the API's own reading endpoint). One row per reply
-- and account. Threads has no direct messages in its API, so everything here is public.
-- Additive.
create table if not exists threads_replies (
  id uuid primary key default gen_random_uuid(),
  ig_account_id uuid not null references ig_accounts(id) on delete cascade,
  reply_id text not null,
  root_post_id text not null,
  replied_to_id text,
  username text,
  text text not null default '',
  permalink text,
  replied_at timestamptz,
  source text not null default 'poll' check (source in ('poll', 'webhook')),
  status text not null default 'new' check (status in ('new', 'ignored', 'matched', 'replied', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  unique (ig_account_id, reply_id)
);
create index if not exists threads_replies_account on threads_replies (ig_account_id, status, created_at desc);
