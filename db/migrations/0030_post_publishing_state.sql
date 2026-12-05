-- Posts panel, phase 3. Additive: a post being sent to Meta right now is 'publishing', so two
-- clicks (or a click and the worker) never send the same post twice.
alter table social_posts drop constraint if exists social_posts_status_check;
alter table social_posts add constraint social_posts_status_check
  check (status in ('draft', 'approved', 'scheduled', 'published', 'failed', 'publishing'));
