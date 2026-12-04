-- Coordinator API, phase B: every change the coordinator makes is recorded. Additive only.
-- Who asked (which key, or the old PLUGCHAT_COORDINATOR_SECRET), what, on what, the state
-- before and after, and whether the owner's approval came with the request.
-- Never stores a key value, a token or a message body.
create table if not exists coordinator_audit (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  key_id uuid references coordinator_keys(id) on delete set null,
  key_name text not null,                 -- the key's name, or 'env' for PLUGCHAT_COORDINATOR_SECRET
  action text not null,                   -- agent.create, agent.update, agent.delete, agent.link, agent.unlink...
  target_type text not null,
  target_id text,
  before jsonb,
  after jsonb,
  confirmed_by_owner boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists coordinator_audit_user on coordinator_audit (user_id, created_at desc);
