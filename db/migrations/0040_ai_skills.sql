-- AI skills: each agent can have skills (a name, a description that says what it does and
-- when to use it, and a body loaded only when the subject matches). Additive only: nothing
-- reads this table yet, so the running version is unaffected.
--
-- learning_mode null = follow the agent's learning_mode; a value overrides it for this skill.
-- Lessons may belong to a skill (null = a loose lesson of the agent, as before).

create table if not exists ai_skills (
  id uuid primary key default gen_random_uuid(),
  agent_id uuid not null references ai_agents(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 64 and name ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  description text not null check (char_length(description) between 1 and 1024),
  body text not null default '',
  enabled boolean not null default true,
  version int not null default 1 check (version >= 1),
  learning_mode text check (learning_mode in ('manual','semi','auto')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (agent_id, name)
);
create index if not exists ai_skills_agent_idx on ai_skills (agent_id, enabled);
drop trigger if exists ai_skills_updated_at on ai_skills;
create trigger ai_skills_updated_at before update on ai_skills
  for each row execute function set_updated_at();

-- deleting a skill keeps its lessons, as loose lessons of the agent
alter table ai_lessons add column if not exists skill_id uuid references ai_skills(id) on delete set null;
create index if not exists ai_lessons_skill_idx on ai_lessons (skill_id) where skill_id is not null;
