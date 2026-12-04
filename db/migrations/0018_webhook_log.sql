-- Every POST that reaches /webhook, kept short: when, how the signature checked out,
-- what it carried and how many events were new. It tells "Meta did not send" apart
-- from "Plugchat dropped it". No secrets, tokens or message text are stored here.
create table if not exists webhook_log (
  id bigint generated always as identity primary key,
  received_at timestamptz not null default now(),
  signature text not null,   -- ok:instagram | ok:facebook | bad | missing | verify:ok | verify:fail
  object text,
  items jsonb not null default '[]',
  inserted int not null default 0,
  note text
);
create index if not exists webhook_log_received_at on webhook_log (received_at desc);
