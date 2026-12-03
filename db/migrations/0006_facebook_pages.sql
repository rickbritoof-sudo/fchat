-- Facebook Pages next to Instagram accounts. A Page lives in ig_accounts with
-- platform = 'facebook': ig_user_id holds the Page id (the webhook entry.id),
-- username the Page name and access_token_enc the Page token, which does not expire.
alter table ig_accounts add column if not exists platform text not null default 'instagram';
alter table ig_accounts drop constraint if exists ig_accounts_platform_check;
alter table ig_accounts add constraint ig_accounts_platform_check check (platform in ('instagram','facebook'));
