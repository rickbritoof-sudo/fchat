-- AI triggers: the AI answers people who DM a keyword, reply to a story or mention the
-- business in a story, following an instruction written by the team for each case.

create table if not exists ai_triggers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  kind text not null check (kind in ('keyword','story_reply','story_mention')),
  keywords text[] not null default '{}',       -- keyword: normalized (lowercase, no accents)
  instruction text not null default '',        -- what the AI must do in this case
  link_title text not null default '',         -- optional button sent with the answer
  link_url text not null default '',
  enabled boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_triggers_user_idx on ai_triggers (user_id, created_at);
-- one configuration per story case
create unique index if not exists ai_triggers_story_one on ai_triggers (user_id, kind) where kind <> 'keyword';
drop trigger if exists ai_triggers_updated_at on ai_triggers;
create trigger ai_triggers_updated_at before update on ai_triggers
  for each row execute function set_updated_at();

-- Each time a trigger fired for a contact: counts on the page and the per-contact limit.
create table if not exists ai_trigger_hits (
  id uuid primary key default gen_random_uuid(),
  trigger_id uuid not null references ai_triggers(id) on delete cascade,
  contact_id uuid not null references contacts(id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists ai_trigger_hits_idx on ai_trigger_hits (trigger_id, contact_id, created_at desc);

-- true = the AI answers every DM; false = only the ones that fire a trigger.
alter table ai_settings add column if not exists answer_all boolean not null default true;

-- messages: someone mentioned the business in their story.
alter table messages drop constraint if exists messages_kind_check;
alter table messages add constraint messages_kind_check
  check (kind in ('text','template','quick_reply','postback','media','private_reply','story_reply','story_mention','note'));
