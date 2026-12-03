-- AI assistant: answers DMs with the business knowledge base through OpenRouter.
-- One configuration per dashboard user (today, the owner).

create table if not exists ai_settings (
  user_id uuid primary key references users(id) on delete cascade,
  enabled boolean not null default false,       -- answers real DMs only when true
  model text not null default '',               -- OpenRouter model id, e.g. provider/model
  fallback_model text not null default '',      -- used if the main one fails
  api_key_enc bytea,                            -- OpenRouter key, AES-256-GCM with TOKEN_ENC_KEY
  assistant_name text not null default '',
  business_name text not null default '',
  knowledge text not null default '',           -- services, prices, hours, address, FAQ...
  tone text not null default '',                -- extra instructions: how to talk
  handoff_message text not null default '',     -- what the patient reads when a person takes over
  monthly_budget_usd numeric(10,2) not null default 10,
  max_replies int not null default 10,           -- AI replies in a row before calling a person
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
drop trigger if exists ai_settings_updated_at on ai_settings;
create trigger ai_settings_updated_at before update on ai_settings
  for each row execute function set_updated_at();

-- Every call to the model, for the monthly spending limit.
create table if not exists ai_usage (
  id bigint generated always as identity primary key,
  user_id uuid not null references users(id) on delete cascade,
  contact_id uuid references contacts(id) on delete set null,
  source text not null check (source in ('dm','simulator')),
  model text,
  prompt_tokens int not null default 0,
  completion_tokens int not null default 0,
  cost_usd numeric(12,6) not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists ai_usage_user_idx on ai_usage (user_id, created_at);

-- Per conversation: 'auto' = the AI may answer; 'human' = a person took over.
alter table contacts add column if not exists ai_mode text not null default 'auto';
alter table contacts drop constraint if exists contacts_ai_mode_check;
alter table contacts add constraint contacts_ai_mode_check check (ai_mode in ('auto','human'));
alter table contacts add column if not exists ai_handoff_reason text;
alter table contacts add column if not exists ai_handoff_at timestamptz;

-- Marks the messages the AI wrote, for the "AI" badge in the inbox.
alter table messages add column if not exists ai boolean not null default false;
