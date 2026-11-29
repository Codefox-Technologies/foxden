-- Slack, slice 2: a Slack app and one thread per conversation, outbound
-- (docs/superpowers/specs/2026-10-21-culpeo-slack-design.md §5.2, §12).
--
-- An inbox can now choose 'app': a thread per conversation in a channel the operator
-- picked, posted with the operator's own bot token. The connection (one workspace per
-- instance) holds the bot token and signing secret as AES-256-GCM boxes keyed from
-- APP_SECRET; a disconnected row keeps none. Slice 3 widens slack_inbound beyond echoes.
alter table slack_inbox_settings
  drop constraint slack_inbox_settings_delivery_check,
  add constraint slack_inbox_settings_delivery_check check (delivery in ('off', 'webhook', 'app')),
  -- The channel threads open in: a public (C…) or private (C… or the older G…) channel.
  add column channel_id text check (channel_id ~ '^[CG][A-Z0-9]{2,30}$'),
  add column channel_url text check (channel_url ~ '^https://[a-z0-9-]+(\.enterprise)?\.slack\.com/archives/[CG][A-Z0-9]{2,30}$'),
  add column channel_label text check (char_length(channel_label) between 1 and 80),
  -- 'missing': Slack refused a post because the channel was archived or deleted, or the
  -- app was removed from it. Check returns it to 'ok'.
  add column channel_state text not null default 'unchecked' check (channel_state in ('unchecked', 'ok', 'missing')),
  add column open_threads_for text not null default 'needs_people' check (open_threads_for in ('needs_people', 'every_conversation')),
  add column mention_group_label text check (char_length(mention_group_label) between 1 and 120),
  add constraint slack_inbox_settings_channel check (delivery <> 'app' or channel_id is not null);

create table slack_connections (
  id uuid primary key,
  -- The seam (spec §5.1): a managed backend adds a value here in its own migration.
  backend text not null default 'direct' check (backend in ('direct')),
  transport text not null default 'http' check (transport in ('http', 'socket')),
  state text not null default 'active' check (state in ('active', 'token_revoked', 'unreadable', 'disconnected')),
  team_id text not null check (team_id ~ '^[TE][A-Z0-9]{2,30}$'),
  team_name text not null check (char_length(team_name) between 1 and 200),
  bot_user_id text not null check (bot_user_id ~ '^[UW][A-Z0-9]{2,30}$'),
  bot_id text not null check (bot_id ~ '^B[A-Z0-9]{2,30}$'),
  bot_token_box text,
  signing_secret_box text,
  app_token_box text,
  key_version integer not null default 1,
  source text not null default 'settings' check (source in ('settings', 'environment')),
  env_fingerprint text,
  connected_by uuid references users(id) on delete set null,
  connected_at timestamptz not null default now(),
  disconnected_at timestamptz,
  url_verified_at timestamptz,
  last_event_at timestamptz,
  last_post_at timestamptz,
  socket_seen_at timestamptz,
  -- A code, never Slack's body: 'bad_signature' records a request that carried Slack's
  -- headers and failed the check, which Settings shows as degraded for 10 minutes.
  last_error text check (last_error ~ '^[a-z0-9_.:-]{1,64}$'),
  last_error_at timestamptz,
  revision integer not null default 1,
  constraint slack_connections_credentials check (state = 'disconnected' or bot_token_box is not null),
  constraint slack_connections_signing_secret check (state = 'disconnected' or transport <> 'http' or signing_secret_box is not null),
  constraint slack_connections_wiped check (state <> 'disconnected' or (bot_token_box is null and signing_secret_box is null and app_token_box is null))
);
-- One workspace per instance: at most one connection that is not disconnected.
create unique index slack_connections_live_idx on slack_connections ((true)) where state <> 'disconnected';
create index slack_connections_team_idx on slack_connections (team_id, connected_at desc);

alter table slack_deliveries
  add constraint slack_deliveries_connection_fk foreign key (connection_id) references slack_connections(id) on delete cascade;

-- Conversation ↔ channel and thread, forever: a reopen continues the same thread, and a
-- reconnect to the same workspace keeps the connection row and so the mapping. thread_ts is
-- null until the parent (the card) is posted. opened_message_id is the visitor message the
-- card quotes at full text.
create table slack_threads (
  conversation_id uuid primary key references conversations(id) on delete cascade,
  connection_id uuid not null references slack_connections(id) on delete cascade,
  channel_id text not null check (channel_id ~ '^[CG][A-Z0-9]{2,30}$'),
  thread_ts text check (thread_ts ~ '^[0-9]{1,12}\.[0-9]{1,8}$'),
  opened_reason text not null check (opened_reason in ('new', 'handoff', 'reopened', 'every_conversation', 'heal')),
  opened_message_id uuid,
  card_rendered_version integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index slack_threads_ts_idx on slack_threads (connection_id, channel_id, thread_ts) where thread_ts is not null;

-- Durable accept within Slack's three seconds. Slice 2 keeps only echoes of Culpeo's own
-- posts (for reconciling an uncertain send); slice 3 adds replies, edits and clicks. body
-- holds ids and timestamps only.
create table slack_inbound (
  id uuid primary key,
  connection_id uuid not null references slack_connections(id) on delete cascade,
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 200),
  kind text not null check (kind in ('echo')),
  body jsonb not null default '{}'::jsonb,
  state text not null default 'pending' check (state in ('pending', 'done', 'ignored', 'refused', 'failed')),
  outcome text check (outcome ~ '^[a-z0-9_.:-]{1,64}$'),
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (connection_id, dedupe_key)
);
create index slack_inbound_pending_idx on slack_inbound (received_at) where state = 'pending';
