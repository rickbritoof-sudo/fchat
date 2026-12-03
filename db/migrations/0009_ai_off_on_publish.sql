-- The AI goes to production turned off: whoever tested it on a preview that shares this
-- database turns it on again in Atendente IA, once, knowing it now answers real DMs.
update ai_settings set enabled = false;
