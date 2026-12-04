-- The agent answers any public comment, even without a keyword (owner's choice per agent).
-- Off by default. A comment no automation took waits a few minutes, then the AI answers it
-- in public about what the person asked, using only the knowledge base; when it does not
-- know, it asks the person to call in the DM. Once per person per post, never our own
-- comments, never the same comment twice.

alter table ai_agents add column if not exists answer_comments boolean not null default false;

alter table comment_events add column if not exists ai_reply_status text
  check (ai_reply_status in ('pending','sending','sent','team','skipped','failed'));
alter table comment_events add column if not exists ai_reply_due_at timestamptz;
alter table comment_events add column if not exists ai_reply_text text;
alter table comment_events add column if not exists ai_reply_id text;

create index if not exists comment_events_ai_due on comment_events (ai_reply_due_at) where ai_reply_status = 'pending';
-- one AI answer per person per post
create unique index if not exists comment_events_ai_one_per_post on comment_events (ig_account_id, media_id, igsid)
  where ai_reply_status in ('pending','sending','sent','team');

alter table ai_usage drop constraint if exists ai_usage_source_check;
alter table ai_usage add constraint ai_usage_source_check check (source in ('dm','simulator','import','followup','audio','learning','comment'));
