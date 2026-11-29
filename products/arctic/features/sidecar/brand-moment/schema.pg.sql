-- The brand moment's durable state: one row per meeting, holding the composed
-- clip and everything needed to say where it came from.
--
-- Its own table, deliberately NOT a field on the Sidecar session document. The
-- live observer rewrites that document whenever transcript arrives, and a
-- composition finishing at the same moment would either lose its result or
-- clobber an observation. Two writers, two rows.
--
-- `org_id` is duplicated from the parent meeting so every predicate in
-- server/store.ts can be tenant-scoped even when the caller already holds a
-- meeting id — an opaque id must never become a cross-tenant capability.
create table if not exists sidecar_brand_moments (
  meeting_id        text primary key references meetings(id) on delete cascade,
  org_id            text not null,
  status            text not null default 'idle'
                      check (status in ('idle', 'composing', 'ready', 'failed')),

  -- Provenance of the source material, so a preview can always say what it was
  -- built from. Never the asset bytes themselves and never anything from the
  -- meeting: no transcript, no notes, no attendee identity.
  source_label      text,
  source_domain     text,
  source_origin     text check (source_origin in ('manual', 'brand-kit')),
  accent            text,
  -- Content hash of the exact inputs. Two identical requests are the same
  -- artifact, which is what makes a duplicate press cost nothing.
  input_hash        text,

  -- The composed clip. A BLOB rather than a path because it is small (seconds
  -- of 720p VP9), because retention then means DELETE rather than a filesystem
  -- sweep that can drift from the row, and because `on delete cascade` above
  -- makes a deleted meeting take its client's branded frames with it.
  asset_id          text,
  media             bytea,
  media_bytes       integer,
  duration_ms       integer,
  width             integer,
  height            integer,
  codec             text,

  -- What made it. `template_version` is the server-owned motion template; the
  -- provider columns stay null until a model is involved (Phase 3) and exist so
  -- that a paid render can record what it cost and which task produced it.
  template_version  text,
  provider          text,
  provider_model    text,
  provider_task_id  text,
  provider_cost_usd double precision,

  attempts          integer not null default 0,
  -- Presentation is counted, never inferred: "was this shown in a call, and
  -- when" is an audit question, and the answer may not depend on a log level.
  present_count     integer not null default 0,
  presented_at      text,
  -- A CODE, never a provider's free text or a raw error message.
  last_error_code   text,

  created_at        text not null default arctic_now(),
  updated_at        text not null default arctic_now()
);
create index if not exists sidecar_brand_moments_org_idx
  on sidecar_brand_moments (org_id, meeting_id);
-- The retention sweep's index: find what has aged out without scanning blobs.
create index if not exists sidecar_brand_moments_age_idx
  on sidecar_brand_moments (updated_at);
