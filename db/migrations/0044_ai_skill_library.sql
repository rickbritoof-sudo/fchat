-- Skills installed from the shared library keep where they came from, so the panel can warn
-- when the library has a newer version. Additive only; null = a skill written by hand.
alter table ai_skills add column if not exists library_name text;
alter table ai_skills add column if not exists library_version int;
