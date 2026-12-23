-- Work layer — 0006: change sets (PRD C9, §7.3, §9.1–9.5) and field conversion (§6.5 under ruling 57).
--
-- Configuration is still data; every configuration change is a change set:
--   propose → review (diff + impact) → approve (ui only, hash-bound) → apply → rollback.
-- A field conversion is an in-place `ALTER TABLE … ALTER COLUMN … TYPE … USING`
-- on the type's table, run inside the change set's apply transaction under the
-- type's EXCLUSIVE gate (ruling 57). There is no staging table: the dry run and
-- the apply evaluate the SAME SQL expressions (lib/changesets/conversion/rules.ts),
-- and a failed conversion rolls the whole transaction back.
--
-- NULL trap (spine §2): every CHECK over a nullable column can never evaluate to NULL.

-- Views. Lane A owns `board_view` (its 0003); this is the spine §4 shape so the
-- change-set appliers have a table to write when this lane runs alone. After the
-- merge A's 0003 creates it first and this statement is a no-op.
CREATE TABLE IF NOT EXISTS board_view (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  board_id      uuid NOT NULL REFERENCES board(id),
  key           text NOT NULL,
  name          text NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('table','kanban')),
  definition    jsonb NOT NULL,
  position      integer NOT NULL,
  archived_at   timestamptz,
  UNIQUE (board_id, key)
);

-- One row per proposal VERSION. A rebase writes a new version with a new base
-- and hash; approvals never carry over (ruling 30).
CREATE TABLE config_proposal (
  id                uuid NOT NULL,
  version           integer NOT NULL CHECK (version >= 1),
  workspace_id      uuid NOT NULL REFERENCES workspace(id),
  proposer_id       uuid NOT NULL REFERENCES principal(id),
  channel           text NOT NULL CHECK (channel IN ('ui','api_key','oauth','suite','agent','internal')),
  kind              text NOT NULL DEFAULT 'change_set' CHECK (kind IN ('change_set','rollback')),
  summary           text,
  base_revision     bigint NOT NULL CHECK (base_revision >= 0),
  hash              text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  operations        jsonb NOT NULL,          -- the parsed ops (keys, never ids)
  risk              text NOT NULL CHECK (risk IN ('additive_safe','behavioural','destructive')),
  authorities       text[] NOT NULL,         -- 'admin' | 'owner:<board id>' — who must approve
  review            jsonb NOT NULL,          -- per-op classification, diff, impact, dependents
  board_ids         uuid[] NOT NULL DEFAULT '{}', -- existing boards the ops touch (visibility, ruling 53)
  new_private_owner uuid[] NOT NULL DEFAULT '{}', -- owners named by create_board … private
  new_private_unowned boolean NOT NULL DEFAULT false,
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open','applied','superseded','withdrawn')),
  applied_revision  bigint,
  last_error        jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, version),
  CONSTRAINT config_proposal_applied_has_revision CHECK ((status = 'applied') = (applied_revision IS NOT NULL)),
  -- Referenced by config_approval's composite key, so an approval binds the exact hash + base.
  UNIQUE (id, version, hash, base_revision)
);
CREATE INDEX config_proposal_ws_idx ON config_proposal (workspace_id, created_at DESC);
CREATE INDEX config_proposal_proposer_idx ON config_proposal (proposer_id, created_at DESC);
-- Only one open version per proposal.
CREATE UNIQUE INDEX config_proposal_one_open ON config_proposal (id) WHERE status = 'open';

-- Approvals are recorded only from the app (§9.2) and bound to (id, version, hash, base).
CREATE TABLE config_approval (
  proposal_id    uuid NOT NULL,
  version        integer NOT NULL,
  hash           text NOT NULL,
  base_revision  bigint NOT NULL,
  approver_id    uuid NOT NULL REFERENCES principal(id),
  channel        text NOT NULL CHECK (channel = 'ui'),
  authorities    text[] NOT NULL CHECK (cardinality(authorities) >= 1),
  decided_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (proposal_id, version, approver_id),
  FOREIGN KEY (proposal_id, version, hash, base_revision)
    REFERENCES config_proposal (id, version, hash, base_revision) ON DELETE CASCADE
);

-- The applied history. `snapshot_before` / `snapshot_after` are the whole
-- configuration model (lib/changesets/model.ts), so rollback to any revision
-- that a change set produced or started from can be generated (§9.5).
-- `revision` is workspace.config_revision after the apply; the primitive
-- appliers bump it once per operation, so it is not always base + 1.
CREATE TABLE config_revision (
  workspace_id      uuid NOT NULL REFERENCES workspace(id),
  revision          bigint NOT NULL,
  base_revision     bigint NOT NULL,
  proposal_id       uuid NOT NULL,
  proposal_version  integer NOT NULL,
  proposal_hash     text NOT NULL,
  operations        jsonb NOT NULL,
  snapshot_before   jsonb NOT NULL,
  snapshot_after    jsonb NOT NULL,
  applied_by        uuid NOT NULL REFERENCES principal(id),
  channel           text NOT NULL,
  applied_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, revision),
  CHECK (revision > base_revision),
  -- Applying is idempotent by proposal id and version (ruling 30).
  UNIQUE (proposal_id, proposal_version),
  FOREIGN KEY (proposal_id, proposal_version) REFERENCES config_proposal (id, version)
);

-- One row per conversion that ran (ruling 57: one transaction, so a row exists
-- only for a conversion that committed). Per-record history is in
-- record_event (kind 'converted', cause 'conversion', cause_ref = this id).
CREATE TABLE field_conversion (
  id                uuid PRIMARY KEY,
  workspace_id      uuid NOT NULL REFERENCES workspace(id),
  field_id          uuid NOT NULL REFERENCES field(id),
  object_type_id    uuid NOT NULL REFERENCES object_type(id),
  from_type         text NOT NULL,
  to_type           text NOT NULL,
  from_options      jsonb NOT NULL,
  to_options        jsonb NOT NULL,
  proposal_id       uuid,
  proposal_version  integer,
  restored_from     uuid REFERENCES field_conversion(id), -- a rollback that restored this conversion's before-values
  records           integer NOT NULL CHECK (records >= 0),  -- records holding a value
  converted         integer NOT NULL CHECK (converted >= 0),
  lossy             integer NOT NULL CHECK (lossy >= 0),
  failed            integer NOT NULL CHECK (failed >= 0),
  restored          integer NOT NULL DEFAULT 0 CHECK (restored >= 0),
  config_revision   bigint NOT NULL,          -- the revision its history events carry
  report            jsonb NOT NULL,         -- examples per status, timings
  duration_ms       integer NOT NULL CHECK (duration_ms >= 0),
  started_by        uuid NOT NULL REFERENCES principal(id),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX field_conversion_field_idx ON field_conversion (field_id, created_at DESC);

-- A conversion's per-record work table and history outbox. Written inside the
-- conversion's transaction (so its history is as durable as its values), with
-- no foreign keys: the FK checks on record_event / record_event_field cost
-- ~200 µs a record, which would be 40 s of blocked writers at 200k records.
-- Right after commit (outside the type gate) `expandConversionHistory` moves
-- the changed rows into record_event + record_event_field — with the event ids
-- reserved in the conversion's transaction, so history order is exact — and
-- deletes them. Rows still here after a crash are expanded by the next call.
CREATE TABLE field_conversion_change (
  conversion_id   uuid NOT NULL,
  record_id       uuid NOT NULL,
  board_id        uuid NOT NULL,
  num             bigint NOT NULL,
  before          jsonb,
  after           jsonb,
  status          text NOT NULL,
  reason          text,
  event_id        bigint,           -- reserved from record_event's sequence; NULL = value unchanged, no event
  record_version  bigint,
  PRIMARY KEY (conversion_id, record_id)
);
CREATE INDEX record_event_cause_ref_idx ON record_event (cause_ref) WHERE cause_ref IS NOT NULL;

-- ── conversion helpers (§6.5 rules; lib/changesets/conversion/rules.ts) ─────
-- They never raise: a value that doesn't convert yields NULL, and the caller
-- classifies it as failed. Written in plpgsql so the planner can't constant-fold
-- a guarded branch (make_date on a bad month) ahead of its guard.

-- "1234.5" or "1,234.5" (thousands commas, dot decimal) only. "1.234,5", "£12",
-- "12 345" and "1e3" are NOT numbers here: they fail rather than guess.
CREATE FUNCTION work_conv_number(t text) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE s text := btrim(t);
BEGIN
  IF s ~ '^[+-]?[0-9]+(\.[0-9]+)?$' THEN RETURN s::numeric; END IF;
  IF s ~ '^[+-]?[0-9]{1,3}(,[0-9]{3})+(\.[0-9]+)?$' THEN RETURN replace(s, ',', '')::numeric; END IF;
  RETURN NULL;
END $$;

-- "2026-09-29" or "29/09/2026" (day first); impossible dates (30 Feb) fail.
CREATE FUNCTION work_conv_date(t text) RETURNS date
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE AS $$
DECLARE s text := btrim(t); y int; m int; d int; first date;
BEGIN
  IF s ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' THEN
    y := substr(s, 1, 4)::int; m := substr(s, 6, 2)::int; d := substr(s, 9, 2)::int;
  ELSIF s ~ '^[0-9]{1,2}/[0-9]{1,2}/[0-9]{4}$' THEN
    y := split_part(s, '/', 3)::int; m := split_part(s, '/', 2)::int; d := split_part(s, '/', 1)::int;
  ELSE
    RETURN NULL;
  END IF;
  IF y < 1 OR m < 1 OR m > 12 OR d < 1 OR d > 31 THEN RETURN NULL; END IF;
  first := make_date(y, m, 1);
  IF extract(month FROM first + (d - 1)) <> m THEN RETURN NULL; END IF;
  RETURN first + (d - 1);
END $$;

-- Line breaks (and the spaces around them) become one space; ends trimmed.
CREATE FUNCTION work_conv_one_line(t text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT btrim(regexp_replace(t, '[ \t]*[\r\n]+[ \t]*', ' ', 'g'), E' \t')
$$;

-- text → number: work_conv_number, then the target's decimals, then the
-- 15 significant digits a JS number (the app's value form) keeps. NULL = failed.
CREATE FUNCTION work_conv_to_number(t text, decimals int) RETURNS numeric
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE n numeric := work_conv_number(t);
BEGIN
  IF n IS NULL OR abs(n) >= 1e300 THEN RETURN NULL; END IF;
  IF decimals IS NOT NULL THEN n := trim_scale(round(n, decimals)); END IF;
  IF n::float8::numeric <> n THEN n := trim_scale(n::float8::numeric); END IF;
  RETURN n;
END $$;
