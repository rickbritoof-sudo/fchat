-- A draft sent to several destinations is one social_posts row per destination account (each
-- with its own approval, status, error and attempts); group_id only links them so the owner
-- sees the siblings. Additive.
alter table social_posts add column if not exists group_id uuid;
create index if not exists social_posts_group on social_posts (group_id) where group_id is not null;
