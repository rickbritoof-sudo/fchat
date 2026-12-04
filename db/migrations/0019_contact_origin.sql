-- CRM step 1: where each contact came from (first touch). Additive only.
--
-- Contacts already belong to one connected account (contacts.ig_account_id), so the origin
-- is per account too: the same person on two accounts has two contacts, each with its own.
--
-- source_channel   how they first reached us: instagram_comment, instagram_dm, instagram_story,
--                  facebook_comment, facebook_dm, whatsapp, threads, manual
-- source_post_id   the post/story that brought them (Meta media id), when there is one
-- source_keyword   the keyword that fired (comment trigger or AI keyword in a DM)
-- source_intent    why they came, in their words: copied from the "interesse" field the first
--                  time it is filled (by the AI or by a person), and editable afterwards
-- first_message_at when they first commented or wrote
--
-- First touch wins: the application only fills these while they are empty, so a person who
-- comes back through another channel keeps their original origin.

alter table contacts add column if not exists source_channel text;
alter table contacts add column if not exists source_post_id text;
alter table contacts add column if not exists source_keyword text;
alter table contacts add column if not exists source_intent text;
alter table contacts add column if not exists first_message_at timestamptz;

alter table contacts drop constraint if exists contacts_source_channel_check;
alter table contacts add constraint contacts_source_channel_check check (
  source_channel is null or source_channel in
  ('instagram_comment','instagram_dm','instagram_story','facebook_comment','facebook_dm','whatsapp','threads','manual')
);

create index if not exists contacts_source_channel on contacts (ig_account_id, source_channel);

-- source_intent follows the "interesse" field the first time it gets a value.
create or replace function sync_contact_intent() returns trigger as $$
begin
  if new.value is null or btrim(new.value) = '' then return null; end if;
  if not exists (select 1 from custom_fields where id = new.field_id and key = 'interesse') then
    return null;
  end if;
  update contacts set source_intent = left(btrim(new.value), 200)
  where id = new.contact_id and source_intent is null;
  return null;
end;
$$ language plpgsql;

drop trigger if exists contact_field_values_intent on contact_field_values;
create trigger contact_field_values_intent after insert or update of value on contact_field_values
  for each row execute function sync_contact_intent();

-- ─── backfill of the contacts that already exist ───────────────────────────
-- The earliest comment or inbound message of each contact. Idempotent: only empty rows change.
update contacts c set
  source_channel = f.channel,
  source_post_id = f.post_id,
  source_keyword = f.keyword,
  first_message_at = f.at
from (
  select distinct on (contact_id) contact_id, channel, post_id, keyword, at from (
    select ce.contact_id,
           case when a.platform = 'facebook' then 'facebook_comment' else 'instagram_comment' end channel,
           ce.media_id post_id,
           (select k from unnest(t.keywords_include) k
             where t.match <> 'any' and length(btrim(k)) > 0 and position(lower(btrim(k)) in lower(ce.text)) > 0
             limit 1) keyword,
           ce.commented_at at
    from comment_events ce
    join ig_accounts a on a.id = ce.ig_account_id
    left join triggers t on t.id = ce.trigger_id
    where ce.contact_id is not null
    union all
    select m.contact_id,
           case when a.platform = 'facebook' then 'facebook_dm'
                when m.kind in ('story_reply','story_mention') then 'instagram_story'
                else 'instagram_dm' end,
           case when m.kind = 'story_reply' then m.body #>> '{story,id}' end,
           null,
           m.created_at
    from messages m
    join contacts mc on mc.id = m.contact_id
    join ig_accounts a on a.id = mc.ig_account_id
    where m.direction = 'in'
  ) touches
  order by contact_id, at
) f
where c.id = f.contact_id and c.source_channel is null;

-- intent of the contacts whose "interesse" was already filled
update contacts c set source_intent = left(btrim(v.value), 200)
from contact_field_values v
join custom_fields cf on cf.id = v.field_id and cf.key = 'interesse'
where v.contact_id = c.id and c.source_intent is null and btrim(v.value) <> '';
