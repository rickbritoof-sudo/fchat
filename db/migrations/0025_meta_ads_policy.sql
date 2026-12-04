-- Meta Ads, step 2: how far the Coordinator may go in each ad account, and the spend caps.
-- Additive. Nothing here talks to Meta: later steps (create, publish, adjust) check these rows
-- on the server before any call, whatever the Coordinator asks.
--
-- meta_ads_policies  one row per ad account, set only by the owner on the Anúncios page.
--                    autonomy: 'suggest' (reads and proposes, changes nothing),
--                              'approve' (creates everything paused; turning on, publishing or
--                                         raising spend waits for the owner's approval),
--                              'auto'    (acts alone inside the caps).
--                    Caps are in the ad account's currency and hold at every level.
--                    Kept by ad account id (no foreign key), so connecting again keeps them.
-- meta_ads_actions   every change the Coordinator asks for or makes, with before and after,
--                    and the owner's decision when one is needed.

create table if not exists meta_ads_policies (
  user_id uuid not null references users(id) on delete cascade,
  ad_account_id text not null check (ad_account_id ~ '^act_[0-9]+$'),
  autonomy text not null default 'approve' check (autonomy in ('suggest', 'approve', 'auto')),
  daily_cap numeric(12, 2) not null check (daily_cap > 0),
  monthly_cap numeric(12, 2) not null check (monthly_cap >= daily_cap),
  updated_at timestamptz not null default now(),
  primary key (user_id, ad_account_id)
);

create table if not exists meta_ads_actions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  ad_account_id text not null,
  kind text not null,
  target_type text,
  target_id text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'done', 'failed', 'blocked')),
  requested_by text not null default 'coordinator',
  key_name text,
  reason text,
  payload jsonb not null default '{}',
  before jsonb,
  after jsonb,
  error text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists meta_ads_actions_account on meta_ads_actions (user_id, ad_account_id, created_at desc);
