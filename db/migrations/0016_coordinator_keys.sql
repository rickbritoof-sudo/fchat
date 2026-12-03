-- API keys for the Coordinator API, created in the dashboard (Atendente IA > Coordenador).
-- Only the SHA-256 hash of a key is stored: the value is shown once, when it is created,
-- and cannot be read back. Revoking one key leaves the others working.
-- The old PLUGCHAT_COORDINATOR_SECRET variable keeps working next to these keys.

create table if not exists coordinator_keys (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  key_hash text not null unique,
  hint text not null default '',                       -- last 4 characters, to tell keys apart
  scope text not null default 'read' check (scope in ('read','write')),
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index if not exists coordinator_keys_user on coordinator_keys (user_id, created_at desc);
