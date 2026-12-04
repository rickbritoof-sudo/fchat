-- Posts panel (phases 1-4). Additive only.
-- One row per post of one connected account. Born as a draft; only the owner approves;
-- publishing and scheduling come in later phases and use the same row.
create table if not exists social_posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  ig_account_id uuid not null references ig_accounts(id) on delete cascade,
  type text not null check (type in ('image', 'video', 'reel', 'carousel')),
  media_urls jsonb not null default '[]'::jsonb,   -- public links, never uploaded files
  caption text not null default '',
  hashtags text not null default '',
  first_comment text,
  status text not null default 'draft' check (status in ('draft', 'approved', 'scheduled', 'published', 'failed')),
  scheduled_at timestamptz,
  approved_by text,                                 -- 'panel' or the coordinator key's name
  approved_at timestamptz,
  container_id text,                                -- Meta container, kept while a Reel is processing
  attempts int not null default 0,                  -- publish attempts (the worker stops after 2 retries)
  error text,                                       -- Meta's reason when status = failed
  media_id text,                                    -- id Meta returned
  permalink text,
  published_at timestamptz,
  created_by text not null default 'panel' check (created_by in ('panel', 'coordinator')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists social_posts_account on social_posts (ig_account_id, status, created_at desc);
create index if not exists social_posts_due on social_posts (scheduled_at) where status = 'scheduled';

-- Every publish attempt, so the owner sees what happened.
create table if not exists social_post_attempts (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references social_posts(id) on delete cascade,
  ok boolean not null,
  error text,
  created_at timestamptz not null default now()
);
create index if not exists social_post_attempts_post on social_post_attempts (post_id, created_at);
