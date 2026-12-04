-- Per-account module switches. Additive only.
-- One row per account and module the owner (or the owner's yes through the API) has set.
-- A module with no row is read as: automation and ads ON (that is how accounts already
-- behave, nothing changes by itself); posts and publishing OFF (opt-in, never assumed).
create table if not exists account_switches (
  ig_account_id uuid not null references ig_accounts(id) on delete cascade,
  module text not null check (module in ('automation', 'posts', 'ads', 'publishing')),
  enabled boolean not null,
  updated_at timestamptz not null default now(),
  primary key (ig_account_id, module)
);

-- The master publishing switch starts ON only for accounts that already published before:
-- here, accounts whose linked ad account already turned something on or changed a budget.
insert into account_switches (ig_account_id, module, enabled)
select distinct m.ig_account_id, 'publishing', true
from meta_ad_accounts m
join meta_ads_actions a on a.user_id = m.user_id and a.ad_account_id = m.id
where m.ig_account_id is not null and a.status = 'done' and a.kind in ('activate', 'budget')
on conflict do nothing;
