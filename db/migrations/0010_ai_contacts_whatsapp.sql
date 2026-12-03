-- AI assistant, part 3: the AI fills the contact (fields and tags) from the conversation
-- and, when the person is ready, sends a button that opens the clinic's WhatsApp.

-- true = after each answer the AI saves name, phone, interest and tags it found in the chat.
alter table ai_settings add column if not exists fill_contacts boolean not null default true;
-- Clinic's WhatsApp, digits only with country code (e.g. 5511999999999). Empty = no button.
alter table ai_settings add column if not exists whatsapp_number text not null default '';
alter table ai_settings add column if not exists whatsapp_button text not null default '';
-- What the person sends to the clinic when tapping the button. {nome} {interesse} {resumo} {telefone}
alter table ai_settings add column if not exists whatsapp_message text not null default '';

-- Who wrote a field value: the AI never overwrites what a person typed.
alter table contact_field_values add column if not exists by_ai boolean not null default false;
-- Tags the AI put on a contact (a person can remove them; the AI does not put them back).
alter table contact_tags add column if not exists by_ai boolean not null default false;

-- What the AI understood the person wants, in one sentence, and when it last wrote it.
alter table contacts add column if not exists ai_summary text;
alter table contacts add column if not exists ai_summary_at timestamptz;
-- When the AI sent the WhatsApp button to this person.
alter table contacts add column if not exists whatsapp_sent_at timestamptz;

-- Tags a person removed from a contact, so the AI does not add them again.
create table if not exists contact_tags_removed (
  contact_id uuid not null references contacts(id) on delete cascade,
  tag_name text not null,
  created_at timestamptz not null default now(),
  primary key (contact_id, tag_name)
);
