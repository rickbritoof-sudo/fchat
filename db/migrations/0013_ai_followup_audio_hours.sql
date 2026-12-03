-- AI agents, part 2: follow-up before the 24 h window closes, voice messages and office hours.

-- Follow-up: when the person stops answering, the AI writes once more before Meta's
-- 24 h window closes. One per conversation window, at most followup_max per person.
alter table ai_agents add column if not exists followup_enabled boolean not null default false;
alter table ai_agents add column if not exists followup_hours int not null default 4;          -- hours without an answer
alter table ai_agents add column if not exists followup_max int not null default 2;            -- per person, ever
alter table ai_agents add column if not exists followup_instruction text not null default '';

-- Voice messages: 'transcribe' (turn into text and answer), 'ask_text' (ask to write),
-- 'team' (hand over to a person).
alter table ai_agents add column if not exists audio_mode text not null default 'transcribe';
alter table ai_agents drop constraint if exists ai_agents_audio_mode_check;
alter table ai_agents add constraint ai_agents_audio_mode_check check (audio_mode in ('transcribe','ask_text','team'));

-- Office hours: {"mode": "always" | "outside" | "inside", "days": [1,2,3,4,5], "start": "08:00", "end": "18:00"}
-- 'outside' = the AI answers only outside office hours; 'inside' = only during them.
alter table ai_agents add column if not exists schedule jsonb not null default '{"mode":"always"}';

-- per contact: when the AI last followed up and how many times
alter table contacts add column if not exists ai_followup_at timestamptz;
alter table contacts add column if not exists ai_followups int not null default 0;

alter table ai_usage drop constraint if exists ai_usage_source_check;
alter table ai_usage add constraint ai_usage_source_check check (source in ('dm','simulator','import','followup','audio'));
