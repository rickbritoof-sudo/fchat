-- E-mail capture: where each contact stands with e-mail.
--   none          no e-mail yet
--   captured      we have an address, the person did not agree to receive e-mails (yet)
--   opted_in      the person agreed (a button tap in a flow, or recorded by the owner)
--   declined      the person was asked and said no
--   unsubscribed  the person asked to stop (never e-mailed again, even if the address changes)
-- contacts.email and the status follow the "email" custom field through a trigger, so every
-- way of saving an e-mail (flow, AI, dashboard) is covered.
alter table contacts add column if not exists email_status text not null default 'none';
alter table contacts drop constraint if exists contacts_email_status_check;
alter table contacts add constraint contacts_email_status_check check (email_status in ('none', 'captured', 'opted_in', 'declined', 'unsubscribed'));
alter table contacts add column if not exists email_status_at timestamptz;

create or replace function sync_contact_email() returns trigger as $$
declare
  k text;
begin
  select key into k from custom_fields where id = new.field_id;
  if k = 'email' and btrim(new.value) <> '' then
    update contacts set
      email_status = case
        when email_status = 'none' then 'captured'
        when email is distinct from new.value and email_status in ('opted_in', 'declined') then 'captured'
        else email_status end,
      email_status_at = case
        when email_status = 'none' or (email is distinct from new.value and email_status in ('opted_in', 'declined')) then now()
        else email_status_at end,
      email = new.value
    where id = new.contact_id;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists contact_field_values_email on contact_field_values;
create trigger contact_field_values_email after insert or update of value on contact_field_values
  for each row execute function sync_contact_email();

-- contacts that already have an address
update contacts c set email = v.value, email_status = 'captured', email_status_at = now()
from contact_field_values v join custom_fields f on f.id = v.field_id
where v.contact_id = c.id and f.key = 'email' and btrim(v.value) <> '' and c.email_status = 'none';
update contacts set email_status = 'captured', email_status_at = now() where email_status = 'none' and coalesce(btrim(email), '') <> '';
