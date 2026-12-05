-- Like public comments on a Facebook Page (module switch "like_comments", off by default).
-- Additive: the module list grows and each comment records whether it was liked.
alter table account_switches drop constraint if exists account_switches_module_check;
alter table account_switches add constraint account_switches_module_check
  check (module in ('automation', 'posts', 'ads', 'publishing', 'like_comments'));
alter table comment_events add column if not exists liked_at timestamptz;
alter table comment_events add column if not exists like_error text;
create index if not exists comment_events_liked_idx on comment_events (ig_account_id, liked_at) where liked_at is not null;
