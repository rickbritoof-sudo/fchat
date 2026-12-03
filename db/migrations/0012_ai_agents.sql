-- AI agents: each connected account (Instagram or Facebook Page) points to one agent,
-- with its own knowledge, tone, lessons, triggers and WhatsApp. One agent can serve
-- several accounts (the clinic's Instagram and Facebook); an account with no agent
-- gets no AI answers. The OpenRouter key, model, spending limit and privacy switch
-- stay in ai_settings, shared by all agents.
--
-- Everything that exists today becomes the "Agente principal" and every account
-- already connected is linked to it, so nothing changes until someone creates a
-- second agent.

create table if not exists ai_agents (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  name text not null default '',                -- shown in the dashboard only
  enabled boolean not null default false,       -- answers real DMs only when true
  assistant_name text not null default '',
  business_name text not null default '',
  knowledge text not null default '',
  tone text not null default '',
  handoff_message text not null default '',
  max_replies int not null default 10,
  fill_contacts boolean not null default true,
  whatsapp_number text not null default '',
  whatsapp_button text not null default '',
  whatsapp_message text not null default '',
  answer_all boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists ai_agents_user_idx on ai_agents (user_id, created_at);
drop trigger if exists ai_agents_updated_at on ai_agents;
create trigger ai_agents_updated_at before update on ai_agents
  for each row execute function set_updated_at();

-- the first agent of each user: what was configured until now
insert into ai_agents (user_id, name, enabled, assistant_name, business_name, knowledge, tone, handoff_message,
                       max_replies, fill_contacts, whatsapp_number, whatsapp_button, whatsapp_message, answer_all)
select u.id, 'Agente principal', coalesce(s.enabled, false), coalesce(s.assistant_name, ''), coalesce(s.business_name, ''),
       coalesce(s.knowledge, ''), coalesce(s.tone, ''), coalesce(s.handoff_message, ''), coalesce(s.max_replies, 10),
       coalesce(s.fill_contacts, true), coalesce(s.whatsapp_number, ''), coalesce(s.whatsapp_button, ''),
       coalesce(s.whatsapp_message, ''), coalesce(s.answer_all, true)
from users u left join ai_settings s on s.user_id = u.id
where not exists (select 1 from ai_agents a where a.user_id = u.id);

-- which agent answers each connected account (null = no AI in that account)
alter table ig_accounts add column if not exists ai_agent_id uuid references ai_agents(id) on delete set null;
update ig_accounts acc set ai_agent_id = (select a.id from ai_agents a where a.user_id = acc.user_id order by a.created_at, a.id limit 1)
where acc.ai_agent_id is null;

-- lessons and triggers belong to an agent; deleting the agent deletes them
alter table ai_lessons add column if not exists agent_id uuid references ai_agents(id) on delete cascade;
alter table ai_triggers add column if not exists agent_id uuid references ai_agents(id) on delete cascade;
update ai_lessons l set agent_id = (select a.id from ai_agents a where a.user_id = l.user_id order by a.created_at, a.id limit 1) where agent_id is null;
update ai_triggers t set agent_id = (select a.id from ai_agents a where a.user_id = t.user_id order by a.created_at, a.id limit 1) where agent_id is null;
create index if not exists ai_lessons_agent_idx on ai_lessons (agent_id, created_at desc);
create index if not exists ai_triggers_agent_idx on ai_triggers (agent_id, created_at);

-- A preview shares the database with the running version, which still writes lessons
-- without an agent: those go to the user's first agent.
create or replace function ai_default_agent() returns trigger language plpgsql as $$
begin
  if new.agent_id is null then
    new.agent_id := (select a.id from ai_agents a where a.user_id = new.user_id order by a.created_at, a.id limit 1);
  end if;
  return new;
end $$;
drop trigger if exists ai_lessons_default_agent on ai_lessons;
create trigger ai_lessons_default_agent before insert on ai_lessons for each row execute function ai_default_agent();
drop trigger if exists ai_triggers_default_agent on ai_triggers;
create trigger ai_triggers_default_agent before insert on ai_triggers for each row execute function ai_default_agent();

-- one configuration per story case and agent
drop index if exists ai_triggers_story_one;
create unique index if not exists ai_triggers_story_one_agent on ai_triggers (agent_id, kind) where kind <> 'keyword';

-- spending stays per installation; the agent is kept to show who spent it
alter table ai_usage add column if not exists agent_id uuid references ai_agents(id) on delete set null;
-- which agent wrote each AI message: the inbox shows it and lessons go to it
alter table messages add column if not exists ai_agent_id uuid references ai_agents(id) on delete set null;

-- A newly connected account goes to the agent when there is only one; with several
-- agents the team picks one (until then that account gets no AI answers).
create or replace function ai_account_default_agent() returns trigger language plpgsql as $$
begin
  if new.ai_agent_id is null and (select count(*) from ai_agents a where a.user_id = new.user_id) = 1 then
    new.ai_agent_id := (select a.id from ai_agents a where a.user_id = new.user_id);
  end if;
  return new;
end $$;
drop trigger if exists ig_accounts_default_agent on ig_accounts;
create trigger ig_accounts_default_agent before insert on ig_accounts for each row execute function ai_account_default_agent();
