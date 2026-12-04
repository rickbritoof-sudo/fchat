-- Instagram accounts connected through the unified login (Facebook Login for Business).
-- They live in ig_accounts with platform = 'instagram_fb': ig_user_id holds the Instagram
-- account id (the webhook entry.id), and access_token_enc the Page token, which does not
-- expire and talks to graph.facebook.com.
alter table ig_accounts drop constraint if exists ig_accounts_platform_check;
alter table ig_accounts add constraint ig_accounts_platform_check check (platform in ('instagram','facebook','instagram_fb'));
