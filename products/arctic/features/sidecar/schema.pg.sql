-- Arctic Sidecar's live operator state. This deliberately lives outside the
-- meeting JSON document: observer jobs finish asynchronously and must never
-- overwrite a concurrent title, note, visibility, or status edit. `org_id` is
-- duplicated from the parent row so every Sidecar predicate can remain
-- tenant-scoped even if a caller already holds a meeting id. The state JSON is
-- schema-validated on every read/write; the promoted columns are the durable
-- queue cursor and boot-recovery index.
create table if not exists sidecar_sessions (
  meeting_id          text primary key references meetings(id) on delete cascade,
  org_id               text not null,
  enabled              integer not null default 0 check (enabled in (0, 1)),
  status               text not null default 'idle'
                         check (status in ('idle', 'queued', 'analyzing', 'ready', 'paused', 'failed')),
  last_analyzed_seq    bigint not null default 0,
  input_hash           text,
  run_count            integer not null default 0,
  last_run_ms           integer,
  last_error_code       text,
  state                 text not null,
  created_at            text not null default arctic_now(),
  updated_at            text not null default arctic_now()
);
create index if not exists sidecar_sessions_org_idx
  on sidecar_sessions (org_id, meeting_id);
create index if not exists sidecar_sessions_recovery_idx
  on sidecar_sessions (enabled, status);
