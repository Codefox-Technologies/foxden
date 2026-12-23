-- Culpeo, 0047: email as a way in. A mail sent to an inbox's address becomes a conversation in it, and a person's reply
-- leaves as an email in the same thread (lib/mailbox/). Additive only.
alter table channel_identities
  drop constraint channel_identities_channel_check,
  add constraint channel_identities_channel_check check (channel in ('web', 'whatsapp', 'email'));

-- A mail's files come with names and are not only images.
alter table message_attachments add column filename text;

-- What the mail provider handed over, until the worker has read it. The mail itself is a file in the store
-- (`inbound-email/<id>`), deleted once it is read. `provider_token` is the token the provider signed: one token, one mail.
create table email_inbound (
  id uuid primary key,
  inbox_id uuid not null references inboxes(id) on delete cascade,
  provider_token text not null check (char_length(provider_token) between 1 and 200),
  state text not null default 'pending' check (state in ('pending', 'done', 'ignored', 'failed')),
  outcome text check (outcome ~ '^[a-z0-9_.:-]{1,64}$'),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  -- One mail may be for more than one inbox.
  unique (provider_token, inbox_id)
);
create index email_inbound_due_idx on email_inbound (next_attempt_at) where state = 'pending';

-- Every mail of a conversation by its Message-ID, ours and theirs: how a reply finds its conversation, and why the same
-- mail never lands twice. `automatic` marks one a machine sent, which is never answered.
create table email_messages (
  inbox_id uuid not null references inboxes(id) on delete cascade,
  mail_id text not null check (char_length(mail_id) between 1 and 998),
  conversation_id uuid not null references conversations(id) on delete cascade,
  message_id uuid not null references messages(id) on delete cascade,
  automatic boolean not null default false,
  created_at timestamptz not null default now(),
  primary key (conversation_id, mail_id)
);
create index email_messages_mail_idx on email_messages (inbox_id, mail_id);
create index email_messages_conversation_idx on email_messages (conversation_id, created_at);
create index email_messages_message_idx on email_messages (message_id);

-- Replies on their way out, written in the transaction of the reply (as whatsapp_deliveries is).
create table email_deliveries (
  id uuid primary key,
  conversation_id uuid not null references conversations(id) on delete cascade,
  message_id uuid not null unique references messages(id) on delete cascade,
  recipient text not null check (char_length(recipient) between 3 and 320),
  state text not null default 'pending' check (state in ('pending', 'sending', 'sent', 'failed', 'dead')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text check (last_error ~ '^[a-z0-9_.:-]{1,64}$'),
  created_at timestamptz not null default clock_timestamp(),
  sent_at timestamptz
);
create index email_deliveries_due_idx on email_deliveries (next_attempt_at) where state in ('pending', 'sending', 'failed');
create index email_deliveries_conversation_idx on email_deliveries (conversation_id, created_at);
