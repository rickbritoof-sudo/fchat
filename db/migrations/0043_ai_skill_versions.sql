-- History of the versions of a skill (the panel shows it and can restore one). Additive only.
-- The current text of a skill stays in ai_skills; each saved text is also kept here by version.

create table if not exists ai_skill_versions (
  id uuid primary key default gen_random_uuid(),
  skill_id uuid not null references ai_skills(id) on delete cascade,
  version int not null check (version >= 1),
  description text not null,
  body text not null,
  created_at timestamptz not null default now(),
  unique (skill_id, version)
);

-- skills that already exist start their history at the current version
insert into ai_skill_versions (skill_id, version, description, body)
select id, version, description, body from ai_skills
on conflict (skill_id, version) do nothing;
