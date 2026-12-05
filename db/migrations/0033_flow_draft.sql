-- Visual flow editor: the working copy of an automation's graph.
-- Saving in the editor only writes draft_graph; the live version (automation_versions) changes
-- only when the owner turns the automation on. kind = 'flow' means the graph was drawn in the
-- editor and the form (wizard) can no longer describe it.
alter table automations add column if not exists draft_graph jsonb;
