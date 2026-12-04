-- Lead capture in the flow: the "data received" funnel step.
-- Widens the allowed steps only (additive: every existing row stays valid).
alter table automation_events drop constraint if exists automation_events_step_check;
alter table automation_events add constraint automation_events_step_check check (step in (
  'triggered','public_replied','dm_sent','opened','email_collected',
  'follow_asked','followed','link_sent','link_clicked','reminder_sent','failed','lead_captured'));
