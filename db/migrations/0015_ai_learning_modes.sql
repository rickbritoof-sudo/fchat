-- Learning modes. Until now nothing reached the AI without a person. Now each agent has a
-- learning mode chosen by the owner:
--   manual = as before (the AI never proposes anything; team corrections count at once)
--   semi   = the AI may learn tone-of-voice rules from closed conversations by itself;
--            anything about price, hours, procedures, health or promises waits for approval
--   auto   = the AI learns anything that is not blocked by the guardrails
-- Additive only: a preview shares this database with the running version.

alter table ai_agents add column if not exists learning_mode text not null default 'manual';
alter table ai_agents drop constraint if exists ai_agents_learning_mode_check;
alter table ai_agents add constraint ai_agents_learning_mode_check check (learning_mode in ('manual','semi','auto'));
-- closed conversations up to this moment were already read by the learning job
alter table ai_agents add column if not exists learned_through timestamptz not null default now();

alter table ai_lessons drop constraint if exists ai_lessons_source_check;
alter table ai_lessons add constraint ai_lessons_source_check check (source in ('manual','inbox','simulator','coordinator','auto'));
-- low = tone and manner only; high = touches price, hours, procedures, health, promises, links
alter table ai_lessons add column if not exists risk text not null default 'low';
alter table ai_lessons drop constraint if exists ai_lessons_risk_check;
alter table ai_lessons add constraint ai_lessons_risk_check check (risk in ('low','high'));
-- true = went live without a person looking at it (shown with an Undo button)
alter table ai_lessons add column if not exists auto_activated boolean not null default false;
-- why it is a draft / was discarded / was switched off by the consolidation
alter table ai_lessons add column if not exists reason text not null default '';
-- the owner pressed Undo (or the guardrails discarded it): never learned again
alter table ai_lessons add column if not exists undone_at timestamptz;

alter table ai_usage drop constraint if exists ai_usage_source_check;
alter table ai_usage add constraint ai_usage_source_check check (source in ('dm','simulator','import','followup','audio','learning'));
