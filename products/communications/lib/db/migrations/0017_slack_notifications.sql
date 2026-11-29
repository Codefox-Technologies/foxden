-- Slack, slice 1: notifications through an incoming webhook
-- (docs/superpowers/specs/2026-10-21-culpeo-slack-design.md §5.2, §12).
--
-- One settings row per inbox, read with defaults when absent and written with an
-- expected revision (the embed_settings shape). The webhook URL is a secret: it is
-- stored only as an AES-256-GCM box keyed from APP_SECRET, and a disabled inbox
-- keeps none. Slice 2 widens delivery with 'app' and adds the channel fields;
-- slice 5 widens content with 'summary'.
create table slack_inbox_settings (
  inbox_id uuid primary key references inboxes(id) on delete cascade,
  revision integer not null default 1,
  delivery text not null default 'off' check (delivery in ('off', 'webhook')),
  webhook_url_box text,
  -- null until Slack has answered a post to the stored URL. 'unreadable' is a box
  -- this server can no longer open (APP_SECRET changed, as on a restore).
  webhook_state text check (webhook_state in ('ok', 'rejected', 'unreadable')),
  content text not null default 'full' check (content in ('full', 'metadata')),
  mention text not null default 'none' check (mention in ('none', 'here', 'group')),
  mention_group_id text check (mention_group_id ~ '^S[A-Z0-9]{2,30}$'),
  updated_at timestamptz not null default now(),
  constraint slack_inbox_settings_webhook_url check (delivery <> 'webhook' or webhook_url_box is not null),
  constraint slack_inbox_settings_mention_group check (mention <> 'group' or mention_group_id is not null)
);

-- The transactional outbox. A row is written in the same transaction as the
-- conversation change that caused it, so a rolled-back change sends nothing.
-- ref holds ids and codes only (message, audit event, reason): text is rendered
-- at send time under the inbox's current content setting, so switching an inbox
-- to metadata can never leak a queued full-text post. last_error is a code,
-- never a provider body or a URL.
create table slack_deliveries (
  id uuid primary key,
  seq bigserial not null,
  connection_id uuid,
  inbox_id uuid not null references inboxes(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete cascade,
  target text not null check (target in ('app', 'webhook')),
  channel_key text not null,
  kind text not null check (kind in ('thread_open', 'transcript', 'message', 'note', 'handoff', 'resolved', 'reopened', 'notice', 'refusal', 'card', 'test', 'webhook_notice')),
  ref jsonb not null default '{}'::jsonb,
  dedupe_key text unique,
  state text not null default 'pending' check (state in ('pending', 'sending', 'sent', 'failed', 'held', 'dead', 'cancelled')),
  attempts integer not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  slack_ts text,
  last_error text check (last_error ~ '^[a-z0-9_.:-]{1,64}$'),
  created_at timestamptz not null default now(),
  sent_at timestamptz
);
create index slack_deliveries_due_idx on slack_deliveries (state, next_attempt_at) where state in ('pending', 'failed');
create index slack_deliveries_conversation_idx on slack_deliveries (conversation_id, seq);
create index slack_deliveries_inbox_idx on slack_deliveries (inbox_id, state);
create unique index slack_deliveries_card_idx on slack_deliveries (conversation_id) where kind = 'card' and state in ('pending', 'failed', 'held');

-- One post per 1.1 s per channel across every worker, taken under a row lock at
-- claim. A webhook's channel is 'webhook:<inbox>' under connection 'webhook'.
create table slack_pacing (
  connection_key text not null,
  channel_key text not null,
  next_post_at timestamptz not null default '-infinity',
  primary key (connection_key, channel_key)
);
