-- Saved segments of the Contacts list: a name and the filters (search, tag, origin, has e-mail).
create table if not exists contact_segments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  filter jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists contact_segments_user on contact_segments (user_id, created_at);
