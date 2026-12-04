-- CRM step 2: a sales funnel per connected account. Additive only.
--
-- Generic on purpose (any business, not only clinics): the default stages are neutral and
-- the team renames, adds or removes them. Each connected account has its own funnel, so
-- the AI and automations of one account never touch the cards of another.
--
-- crm_pipelines        one funnel per account (more later, if needed)
-- crm_stages           ordered stages; kind open | won | lost; human_only = the AI must not move cards there
-- crm_deals            the card: one contact, one stage. A contact has at most one open card.
--                      status is never written by the application: it follows the stage kind.
-- crm_deal_activities  the card's timeline: created, moved, won, lost, reopened, note

create table if not exists crm_pipelines (
  id uuid primary key default gen_random_uuid(),
  ig_account_id uuid not null references ig_accounts(id) on delete cascade,
  name text not null default 'Funil',
  created_at timestamptz not null default now(),
  unique (ig_account_id)
);

create table if not exists crm_stages (
  id uuid primary key default gen_random_uuid(),
  pipeline_id uuid not null references crm_pipelines(id) on delete cascade,
  name text not null check (length(btrim(name)) between 1 and 40),
  position int not null,
  kind text not null default 'open' check (kind in ('open','won','lost')),
  human_only boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists crm_stages_pipeline on crm_stages (pipeline_id, position);

create table if not exists crm_deals (
  id uuid primary key default gen_random_uuid(),
  ig_account_id uuid not null references ig_accounts(id) on delete cascade,
  pipeline_id uuid not null references crm_pipelines(id) on delete cascade,
  stage_id uuid not null references crm_stages(id),
  contact_id uuid not null references contacts(id) on delete cascade,
  title text,
  value_cents bigint check (value_cents is null or value_cents >= 0),
  status text not null default 'open' check (status in ('open','won','lost')),
  lost_reason text,
  closed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists crm_deals_one_open_per_contact on crm_deals (contact_id) where status = 'open';
create index if not exists crm_deals_board on crm_deals (pipeline_id, stage_id, updated_at desc);

create table if not exists crm_deal_activities (
  id uuid primary key default gen_random_uuid(),
  deal_id uuid not null references crm_deals(id) on delete cascade,
  kind text not null check (kind in ('created','moved','won','lost','reopened','note')),
  from_stage_id uuid references crm_stages(id) on delete set null,
  to_stage_id uuid references crm_stages(id) on delete set null,
  by text not null default 'system' check (by in ('human','ai','system')),
  user_id uuid references users(id) on delete set null,
  note text,
  created_at timestamptz not null default now()
);
create index if not exists crm_deal_activities_deal on crm_deal_activities (deal_id, created_at desc);

-- status follows the stage: a card in a "won" stage is won, and so on.
create or replace function crm_deal_status_from_stage() returns trigger as $$
declare
  k text;
begin
  select kind into k from crm_stages where id = new.stage_id;
  new.status := coalesce(k, 'open');
  if new.status = 'open' then
    new.closed_at := null;
    new.lost_reason := null;
  elsif tg_op = 'INSERT' or old.status is distinct from new.status then
    new.closed_at := now();
  end if;
  if new.status <> 'lost' then new.lost_reason := null; end if;
  new.updated_at := now();
  return new;
end;
$$ language plpgsql;

drop trigger if exists crm_deals_status on crm_deals;
create trigger crm_deals_status before insert or update on crm_deals
  for each row execute function crm_deal_status_from_stage();

-- the default funnel of every account that exists today
insert into crm_pipelines (ig_account_id)
select id from ig_accounts on conflict (ig_account_id) do nothing;

insert into crm_stages (pipeline_id, name, position, kind)
select p.id, s.name, s.position, s.kind
from crm_pipelines p
cross join (values ('Novo', 1, 'open'), ('Em conversa', 2, 'open'), ('Qualificado', 3, 'open'),
                   ('Ganho', 4, 'won'), ('Perdido', 5, 'lost')) s(name, position, kind)
where not exists (select 1 from crm_stages x where x.pipeline_id = p.id);

-- a card in the first stage for every contact who already talked to us
insert into crm_deals (ig_account_id, pipeline_id, stage_id, contact_id)
select c.ig_account_id, p.id,
       (select id from crm_stages s where s.pipeline_id = p.id and s.kind = 'open' order by position limit 1),
       c.id
from contacts c
join crm_pipelines p on p.ig_account_id = c.ig_account_id
where c.first_message_at is not null
  and not exists (select 1 from crm_deals d where d.contact_id = c.id);

insert into crm_deal_activities (deal_id, kind, to_stage_id, by)
select d.id, 'created', d.stage_id, 'system' from crm_deals d
where not exists (select 1 from crm_deal_activities a where a.deal_id = d.id);
