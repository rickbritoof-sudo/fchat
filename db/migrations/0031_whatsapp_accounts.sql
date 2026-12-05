-- A WhatsApp business number is a connected account of its own (platform 'whatsapp'):
-- ig_user_id holds the phone_number_id, username the display number. That way contacts,
-- CRM, inbox, the AI agent and follow-ups are separate per number, like any other account.
alter table ig_accounts drop constraint if exists ig_accounts_platform_check;
alter table ig_accounts add constraint ig_accounts_platform_check check (platform in ('instagram','facebook','instagram_fb','whatsapp'));
-- whatsapp_numbers now points at the WhatsApp account of that number (links made before
-- pointed at another account and are dropped: the number is connected again from the card).
delete from whatsapp_numbers;
