-- WhatsApp, through Meta's WhatsApp Cloud API.
--
-- The second customer-facing channel, and the first one that is not the web widget. Where
-- Slack is a staff surface (a thread people watch and answer in), this is a channel a
-- customer writes from: an inbound message becomes a conversation in an inbox exactly as a
-- web-chat message does, the agent answers it under the same policy, and a staff reply goes
-- back out over the same contact's phone number.
--
-- What makes it different from the widget, and is why most of the rows below exist:
--
--  * There is no session. A phone number is the identity, for life, and `channel_identities`
--    already models that — this migration only has to admit the word.
--  * Meta decides whether an outbound message is allowed. Free-form text is permitted only
--    inside 24 hours of the customer's last message; outside it, only an approved template.
--    So outbound needs a queue that knows the window, not a fire-and-forget send.
--  * Delivery is asynchronous and reported later, over the same webhook as messages.

-- The channel vocabulary. 'web' was the only value since 0002.
alter table channel_identities
  drop constraint channel_identities_channel_check,
  add constraint channel_identities_channel_check check (channel in ('web', 'whatsapp'));

-- One WhatsApp sender per instance, as there is one Slack workspace per instance. The
-- credentials are AES-256-GCM boxes keyed from APP_SECRET, like Slack's (0018).
create table whatsapp_connections (
  id uuid primary key,
  -- The seam: a managed backend adds a value here in its own migration, as Slack's did.
  backend text not null default 'cloud' check (backend in ('cloud')),
  state text not null default 'active' check (state in ('active', 'token_revoked', 'unreadable', 'disconnected')),
  -- Meta's ids. The phone number id is what messages are sent from; the display number is
  -- only ever shown to an operator, so they can tell which number is connected.
  phone_number_id text not null check (phone_number_id ~ '^[0-9]{5,32}$'),
  waba_id text check (waba_id ~ '^[0-9]{5,32}$'),
  display_number text check (char_length(display_number) between 3 and 32),
  verified_name text check (char_length(verified_name) between 1 and 200),
  -- The permanent (system user) access token, the app secret that signs webhooks, and the
  -- verify token Meta echoes back when the webhook is first subscribed.
  access_token_box text,
  app_secret_box text,
  verify_token_box text,
  key_version integer not null default 1,
  -- Which inbox a message to this number lands in. One number, one inbox: routing by
  -- anything else (the text, the time of day) is a product decision nobody has made.
  inbox_id uuid references inboxes(id) on delete set null,
  connected_by uuid references users(id) on delete set null,
  connected_at timestamptz not null default now(),
  disconnected_at timestamptz,
  -- Set when Meta's GET verification handshake succeeded, and when an event last arrived:
  -- Settings reads silence after a send as inbound being broken, as the Slack page does.
  verified_at timestamptz,
  last_event_at timestamptz,
  last_send_at timestamptz,
  last_error text check (last_error ~ '^[a-z0-9_.:-]{1,64}$'),
  last_error_at timestamptz
);
-- At most one live connection, the same shape as slack_connections'.
create unique index whatsapp_connections_live_idx on whatsapp_connections ((state <> 'disconnected')) where state <> 'disconnected';

-- Accepted webhook payloads, processed by the worker. Meta retries, so the dedupe key is
-- its own id: a message's `wamid`, or `status:<wamid>:<status>` for a delivery report.
create table whatsapp_inbound (
  id uuid primary key,
  connection_id uuid not null references whatsapp_connections(id) on delete cascade,
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 300),
  kind text not null check (kind in ('message', 'status', 'unsupported')),
  body jsonb not null default '{}'::jsonb,
  state text not null default 'pending' check (state in ('pending', 'done', 'ignored', 'refused', 'failed')),
  outcome text check (outcome ~ '^[a-z0-9_.:-]{1,64}$'),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (connection_id, dedupe_key)
);
create index whatsapp_inbound_pending_idx on whatsapp_inbound (received_at) where state = 'pending';

-- Outbound messages. A transactional outbox like slack_deliveries: written in the same
-- transaction as the message that caused it, so a rolled-back reply sends nothing.
create table whatsapp_deliveries (
  id uuid primary key,
  seq bigserial not null,
  connection_id uuid not null references whatsapp_connections(id) on delete cascade,
  conversation_id uuid not null references conversations(id) on delete cascade,
  -- The message being sent out. Null for a read receipt, which carries no body.
  message_id uuid references messages(id) on delete cascade,
  kind text not null check (kind in ('text', 'read_receipt')),
  -- E.164, as Meta takes it.
  recipient text not null check (recipient ~ '^[0-9]{6,20}$'),
  state text not null default 'pending'
    check (state in ('pending', 'sending', 'sent', 'failed', 'held', 'dead', 'cancelled')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  -- Meta's own message id once accepted, which later delivery reports refer to.
  wamid text check (char_length(wamid) between 1 and 200),
  -- 'sent' here means Meta accepted it; these come from the status webhook afterwards.
  delivery_state text check (delivery_state in ('sent', 'delivered', 'read', 'failed')),
  last_error text check (last_error ~ '^[a-z0-9_.:-]{1,64}$'),
  dedupe_key text unique,
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index whatsapp_deliveries_conversation_idx on whatsapp_deliveries (conversation_id, seq);
create index whatsapp_deliveries_due_idx on whatsapp_deliveries (next_attempt_at) where state in ('pending', 'failed');

-- When each conversation's customer-service window opened: the last inbound message from
-- them. Meta allows free-form text for 24 hours after it, and only an approved template
-- after that. Kept per conversation rather than computed from messages so the outbox can
-- decide with one read, and so the rule is one column somebody can look at.
alter table conversations
  add column whatsapp_window_opened_at timestamptz;
