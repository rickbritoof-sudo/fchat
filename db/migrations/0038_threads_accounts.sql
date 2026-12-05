-- A Threads profile is a connected account of its own (platform 'threads'): ig_user_id holds
-- the Threads user id, username the Threads handle. It has no webhooks (webhooks_subscribed
-- stays false); the token is a 60-day Threads token renewed by the worker.
alter table ig_accounts drop constraint if exists ig_accounts_platform_check;
alter table ig_accounts add constraint ig_accounts_platform_check check (platform in ('instagram','facebook','instagram_fb','whatsapp','threads'));
