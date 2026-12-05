-- Posts panel, phase 5. Additive: a Facebook Page can also post plain text.
alter table social_posts drop constraint if exists social_posts_type_check;
alter table social_posts add constraint social_posts_type_check check (type in ('image', 'video', 'reel', 'carousel', 'text'));
