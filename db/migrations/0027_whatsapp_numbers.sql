-- Which connected account owns each WhatsApp business number. Everything that arrives on
-- a number (contacts, CRM, inbox, the AI agent) belongs to that account only, so accounts
-- never mix. A number with no row here is "detected" (it sent events) but not yet linked.
create table if not exists whatsapp_numbers (
  phone_number_id text primary key,
  user_id uuid not null references users(id) on delete cascade,
  ig_account_id uuid not null references ig_accounts(id) on delete cascade,
  waba_id text,
  display_phone text,
  created_at timestamptz not null default now()
);
create index if not exists whatsapp_numbers_account on whatsapp_numbers (ig_account_id);
