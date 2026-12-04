-- WhatsApp Cloud API events (messages and delivery statuses), stored as they arrive.
-- Meta retries: dedupe_key makes the same event count once. Nothing processes them yet
-- (next PR); processed_at stays null until then. The business number (phone_number_id)
-- is what will tie each event to one connected account, so accounts never mix.
create table if not exists whatsapp_events (
  id bigint generated always as identity primary key,
  dedupe_key text not null unique,        -- msg:<wamid> | status:<wamid>:<status>
  waba_id text not null,
  phone_number_id text not null,
  kind text not null,                     -- message | status
  wa_id text,                             -- the customer's WhatsApp id (phone digits)
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists whatsapp_events_pending on whatsapp_events (id) where processed_at is null;
create index if not exists whatsapp_events_phone on whatsapp_events (phone_number_id, received_at desc);
