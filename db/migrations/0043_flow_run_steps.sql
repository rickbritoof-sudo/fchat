-- History of each person's way through an automation: one row every time a run enters a node.
-- flow_runs.current_node is overwritten at each step, so without this table we cannot say how
-- many people reached step 2 or where they stopped. Additive; runs that started before this
-- migration simply have no rows.
create table if not exists flow_run_steps (
  id bigserial primary key,
  run_id uuid not null references flow_runs(id) on delete cascade,
  automation_id uuid not null references automations(id) on delete cascade,
  version_id uuid not null references automation_versions(id) on delete cascade,
  node_id text not null,
  entered_at timestamptz not null default now()
);
create index if not exists flow_run_steps_run on flow_run_steps (run_id, id);
create index if not exists flow_run_steps_automation on flow_run_steps (automation_id, node_id);
