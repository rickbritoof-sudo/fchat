-- AI assistant, part 2: free model by default, privacy switch, lessons and import.

-- openrouter/free picks a free model; any other OpenRouter model can be chosen.
alter table ai_settings alter column model set default 'openrouter/free';
update ai_settings set model = 'openrouter/free' where model = '';

-- true = only providers that do not store or train on the conversations.
-- Many free models are only offered by providers that may store them.
alter table ai_settings add column if not exists privacy_strict boolean not null default true;

alter table ai_usage drop constraint if exists ai_usage_source_check;
alter table ai_usage add constraint ai_usage_source_check check (source in ('dm','simulator','import'));

-- What the team taught the AI: approved or corrected answers (example) and rules.
-- Always visible and editable in the dashboard; only enabled ones go to the model.
create table if not exists ai_lessons (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null check (kind in ('example','rule')),
  question text not null default '',        -- example: what the patient asked
  answer text not null,                     -- example: the right answer; rule: the rule
  enabled boolean not null default true,
  source text not null default 'manual' check (source in ('manual','inbox','simulator')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_lessons_user_idx on ai_lessons (user_id, created_at desc);
drop trigger if exists ai_lessons_updated_at on ai_lessons;
create trigger ai_lessons_updated_at before update on ai_lessons
  for each row execute function set_updated_at();
