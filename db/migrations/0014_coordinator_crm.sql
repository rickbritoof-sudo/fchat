-- Coordinator API (write) and the link to a separate WhatsApp CRM.
--
-- 1. Lessons proposed by the coordinator are drafts (enabled = false) until the owner approves.
-- 2. contacts.phone_e164: the phone is the only identity that exists in both Instagram/Facebook
--    and WhatsApp (igsid does not). It is unique per installation (one installation = one owner)
--    and is kept in sync from the "telefone" field by a trigger, so every way of saving that
--    field (the AI, the dashboard, the API) fills it, with no change in the application code.
-- 3. crm_links: which external CRM knows this contact and under what id (several CRMs allowed).

alter table ai_lessons drop constraint if exists ai_lessons_source_check;
alter table ai_lessons add constraint ai_lessons_source_check check (source in ('manual','inbox','simulator','coordinator'));

alter table contacts add column if not exists phone_e164 text;
create unique index if not exists contacts_phone_e164_unique on contacts (phone_e164) where phone_e164 is not null;

-- "(11) 91234-5678" → "+5511912345678". Brazil is the default country: 10-11 digits get +55;
-- 12-13 digits starting with 55, or anything typed with a leading +, keep their country code.
create or replace function normalize_phone_e164(raw text) returns text as $$
declare
  digits text := regexp_replace(coalesce(raw, ''), '\D', '', 'g');
  n int := length(regexp_replace(coalesce(raw, ''), '\D', '', 'g'));
begin
  if n = 0 then return null; end if;
  if left(btrim(raw), 1) = '+' then
    return case when n between 8 and 15 then '+' || digits end;
  end if;
  if n in (10, 11) then return '+55' || digits; end if;
  if n in (12, 13) and left(digits, 2) = '55' then return '+' || digits; end if;
  return null;
end;
$$ language plpgsql immutable;

create or replace function sync_contact_phone() returns trigger as $$
declare
  cid uuid := coalesce(new.contact_id, old.contact_id);
  fid uuid := coalesce(new.field_id, old.field_id);
  phone text;
begin
  if not exists (select 1 from custom_fields where id = fid and key = 'telefone') then
    return null;
  end if;
  phone := case when tg_op = 'DELETE' then null else normalize_phone_e164(new.value) end;
  -- another contact already has this phone: keep this one without it (no duplicate, no error)
  if phone is not null and exists (select 1 from contacts where phone_e164 = phone and id <> cid) then
    phone := null;
  end if;
  update contacts set phone_e164 = phone where id = cid and phone_e164 is distinct from phone;
  return null;
end;
$$ language plpgsql;

drop trigger if exists contact_field_values_phone on contact_field_values;
create trigger contact_field_values_phone after insert or update of value or delete on contact_field_values
  for each row execute function sync_contact_phone();

-- phones already saved
update contacts c set phone_e164 = p.phone
from (
  select distinct on (phone) contact_id, phone from (
    select v.contact_id, normalize_phone_e164(v.value) phone, v.updated_at
    from contact_field_values v join custom_fields f on f.id = v.field_id and f.key = 'telefone'
  ) x where phone is not null order by phone, updated_at desc
) p
where c.id = p.contact_id and c.phone_e164 is null;

create table if not exists crm_links (
  contact_id uuid not null references contacts(id) on delete cascade,
  crm_system text not null,
  external_crm_id text not null,
  created_at timestamptz not null default now(),
  primary key (contact_id, crm_system)
);
create unique index if not exists crm_links_external_unique on crm_links (crm_system, external_crm_id);
