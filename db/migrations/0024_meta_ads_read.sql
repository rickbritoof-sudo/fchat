-- Meta Ads, step 1: read only. Additive.
--
-- meta_ads_connections  the owner's Facebook login with ads_read (60-day user token, encrypted).
--                       Read only: Plugchat never creates, changes or turns on anything in Ads.
-- meta_ad_accounts      the ad accounts that login can see. ig_account_id links each one to a
--                       connected account, so the numbers of one account never mix with another's;
--                       unlinked ones are shown apart.

create table if not exists meta_ads_connections (
  user_id uuid primary key references users(id) on delete cascade,
  access_token_enc bytea not null,
  token_expires_at timestamptz,
  scopes text[] not null default '{}',
  meta_user_name text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists meta_ad_accounts (
  id text primary key check (id ~ '^act_[0-9]+$'),
  user_id uuid not null references users(id) on delete cascade,
  ig_account_id uuid references ig_accounts(id) on delete set null,
  name text not null default '',
  currency text,
  timezone text,
  account_status int,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists meta_ad_accounts_user on meta_ad_accounts (user_id);
