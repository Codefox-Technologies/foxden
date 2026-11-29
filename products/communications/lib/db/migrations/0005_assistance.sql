create table ai_policies (
  inbox_id uuid primary key references inboxes(id),
  mode text not null default 'off' check (mode in ('off', 'draft')),
  revision integer not null default 1 check (revision > 0),
  daily_limit integer not null default 20 check (daily_limit between 1 and 200)
);
create table ai_runs (
  id uuid primary key,
  inbox_id uuid not null references inboxes(id),
  conversation_id uuid not null references conversations(id),
  actor_user_id uuid not null references users(id),
  request_id uuid not null,
  kind text not null check (kind in ('reply', 'summary')),
  state text not null default 'queued' check (state in ('queued', 'running', 'ready', 'needs_review', 'failed', 'stale', 'dismissed', 'sent')),
  conversation_version integer not null,
  policy_revision integer not null,
  knowledge_revision integer not null,
  body text check (length(body) between 1 and 10000),
  citations jsonb not null default '[]' check (jsonb_typeof(citations) = 'array'),
  message_ids jsonb not null default '[]' check (jsonb_typeof(message_ids) = 'array'),
  reason text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  completed_at timestamptz,
  unique (actor_user_id, request_id)
);
create unique index ai_runs_active_idx on ai_runs(conversation_id, kind) where state in ('queued', 'running');
create index ai_runs_history_idx on ai_runs(conversation_id, created_at desc, id desc);
create index ai_runs_queue_idx on ai_runs(state, created_at, id);
create table ai_daily_budgets (
  scope text not null,
  day date not null,
  reserved integer not null check (reserved between 1 and 200),
  primary key (scope, day)
);
create table ai_usage (
  run_id uuid primary key references ai_runs(id),
  provider text not null check (provider in ('anthropic', 'openrouter', 'none')),
  input_tokens integer check (input_tokens >= 0),
  output_tokens integer check (output_tokens >= 0),
  cache_write_tokens integer check (cache_write_tokens >= 0),
  cache_read_tokens integer check (cache_read_tokens >= 0),
  latency_ms integer check (latency_ms >= 0),
  outcome text not null,
  created_at timestamptz not null default now()
);
alter table messages add column ai_run_id uuid references ai_runs(id);
create unique index messages_ai_run_idx on messages(ai_run_id) where ai_run_id is not null;
