-- Sechura Work — 0020: the automation run engine (PRD C19, §8.1–8.4, §8.7–8.9). Lane RE.
--
-- Configuration:  automation (identity, scope, service principal) → automation_version
--                 (immutable, published through a change set) + automation_grant (the boards
--                 the automation's service principal may act on, granted at publish).
-- Dispatch (N12): automation_dispatch, one row per (automation, source event): the version chosen
--                 the first time the event was offered. A redelivery finds it and starts nothing.
-- Runs:           automation_run (envelope: version, interpreter version, config revision, causal
--                 root, depth), run_node per executed node (run_id, node_id, iteration), run_wait
--                 for wait / wait_for, wait_event (the event side of wait_for matching), effect per
--                 action (effect id = run_id:node_id:iteration).
-- Also: the `time_logged` record-event kind and the `automation` channel (a service principal
-- acting on a run; never the System principal, whose channel stays `internal`), and in-app
-- notifications written by the `notify` action.
--
-- NULL trap (spine §2): every CHECK over a nullable column can never evaluate to NULL.

-- ── record events: time_logged + the automation channel ────────────────────
ALTER TABLE record_event DROP CONSTRAINT record_event_kind_check;
ALTER TABLE record_event ADD CONSTRAINT record_event_kind_check CHECK (kind IN ('created','updated','stage_changed','moved_board',
  'archived','restored','linked','unlinked','reparented','commented','converted','time_logged'));
ALTER TABLE record_event DROP CONSTRAINT record_event_channel_check;
ALTER TABLE record_event ADD CONSTRAINT record_event_channel_check
  CHECK (channel IN ('ui','api_key','oauth','suite','agent','internal','automation'));

-- ── automations ────────────────────────────────────────────────────────────
CREATE TABLE automation (
  id                    uuid PRIMARY KEY,
  workspace_id          uuid NOT NULL REFERENCES workspace(id),
  key                   text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name                  text NOT NULL,
  object_type_id        uuid NOT NULL REFERENCES object_type(id),
  -- The principal every run acts as (kind 'automation', channel 'automation'); its authority is
  -- automation_grant, re-checked at every action.
  service_principal_id  uuid NOT NULL UNIQUE REFERENCES principal(id),
  current_version       integer NOT NULL CHECK (current_version >= 1),
  -- Copied from the current version so dispatch filters without reading definitions.
  trigger_kind          text NOT NULL,
  archived_at           timestamptz,
  created_at            timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);
CREATE INDEX automation_dispatch_idx ON automation (workspace_id, object_type_id, trigger_kind) WHERE archived_at IS NULL;

CREATE TABLE automation_version (
  automation_id        uuid NOT NULL REFERENCES automation(id),
  version              integer NOT NULL CHECK (version >= 1),
  definition           jsonb NOT NULL,   -- the validated AutomationDefinition (stored form: stage/choice ids)
  plan                 jsonb NOT NULL,   -- the definition's nodes with their stable node ids
  refs                 jsonb NOT NULL,   -- {fields, stages, boards, types}: ids this version references (§8.9 guard)
  config_revision      bigint NOT NULL,  -- the revision it was published under
  interpreter_version  integer NOT NULL,
  published_by         uuid NOT NULL REFERENCES principal(id),
  proposal_id          uuid,
  proposal_version     integer,
  created_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (automation_id, version)
);

-- The boards an automation's service principal holds a grant on, at what preset. `scope` boards
-- are where its trigger fires (boards of its type); the others are boards its definition names
-- as targets (create_record, move_board …), granted so its actions can write there.
CREATE TABLE automation_grant (
  automation_id  uuid NOT NULL REFERENCES automation(id),
  principal_id   uuid NOT NULL REFERENCES principal(id),
  board_id       uuid NOT NULL REFERENCES board(id),
  preset         text NOT NULL CHECK (preset IN ('edit_all','edit_content','edit_assigned','view_comment')),
  scope          boolean NOT NULL,
  granted_by     uuid NOT NULL REFERENCES principal(id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (automation_id, board_id)
);
CREATE INDEX automation_grant_principal_idx ON automation_grant (principal_id, board_id);
CREATE INDEX automation_grant_board_idx ON automation_grant (board_id);

-- ── dispatch (N12) ─────────────────────────────────────────────────────────
CREATE TABLE automation_dispatch (
  automation_id    uuid NOT NULL REFERENCES automation(id),
  source_event_id  text NOT NULL,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  version          integer NOT NULL,   -- chosen once, the first time the event is dispatched
  event            jsonb NOT NULL,     -- the TriggerEvent
  record_id        uuid,
  causal_root      text NOT NULL,
  depth            integer NOT NULL CHECK (depth >= 0),
  actor_kind       text NOT NULL,
  outcome          text NOT NULL DEFAULT 'pending'
                     CHECK (outcome IN ('pending','started','conditions_false','loop_capped','rate_limited','archived')),
  run_id           uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  decided_at       timestamptz,
  PRIMARY KEY (automation_id, source_event_id),
  CONSTRAINT automation_dispatch_run_iff_started CHECK ((outcome = 'started') = (run_id IS NOT NULL))
);
CREATE INDEX automation_dispatch_created_idx ON automation_dispatch (created_at);

-- ── runs ───────────────────────────────────────────────────────────────────
CREATE TABLE automation_run (
  id                    uuid PRIMARY KEY,
  workspace_id          uuid NOT NULL REFERENCES workspace(id),
  automation_id         uuid NOT NULL REFERENCES automation(id),
  version               integer NOT NULL,
  interpreter_version   integer NOT NULL,
  config_revision       bigint NOT NULL,     -- the revision the run started under (N13)
  source_event_id       text NOT NULL,
  event                 jsonb NOT NULL,
  record_id             uuid,                -- the trigger record, if any
  causal_root           text NOT NULL,
  depth                 integer NOT NULL CHECK (depth >= 0),
  state                 text NOT NULL CHECK (state IN ('running','waiting','succeeded','failed','cancelled')),
  rerun_of              uuid REFERENCES automation_run(id),
  rerun_choice          text CHECK (rerun_choice IS NULL OR rerun_choice IN ('original','current')),
  rerun_by              uuid REFERENCES principal(id),
  error                 jsonb,
  -- Taken when the run was created: wait_for counts only events committed after it (§8.7).
  start_snapshot        pg_snapshot NOT NULL DEFAULT pg_current_snapshot(),
  started_at            timestamptz NOT NULL DEFAULT now(),
  finished_at           timestamptz,
  CONSTRAINT automation_run_rerun_pair CHECK ((rerun_of IS NULL) = (rerun_choice IS NULL)),
  CONSTRAINT automation_run_finished CHECK ((state IN ('succeeded','failed','cancelled')) = (finished_at IS NOT NULL))
);
CREATE INDEX automation_run_automation_idx ON automation_run (automation_id, started_at DESC);
CREATE INDEX automation_run_record_idx ON automation_run (record_id, started_at DESC) WHERE record_id IS NOT NULL;
CREATE INDEX automation_run_rate_idx ON automation_run (automation_id, record_id, started_at);
CREATE INDEX automation_run_live_idx ON automation_run (automation_id, version) WHERE state IN ('running','waiting');
-- The cascade budget counts a causal root's runs (dispatch.ts CASCADE_LIMIT; RE review RE-3).
CREATE INDEX automation_run_root_idx ON automation_run (causal_root);

CREATE TABLE run_node (
  run_id       uuid NOT NULL REFERENCES automation_run(id),
  node_id      text NOT NULL,
  iteration    integer NOT NULL CHECK (iteration >= 0),
  kind         text NOT NULL,
  state        text NOT NULL CHECK (state IN ('succeeded','failed','waiting','resumed','timed_out','uncertain','cancelled')),
  output       jsonb,
  error        jsonb,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  PRIMARY KEY (run_id, node_id, iteration)
);

CREATE TABLE run_wait (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  run_id        uuid NOT NULL REFERENCES automation_run(id),
  node_id       text NOT NULL,
  iteration     integer NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('wait','wait_for')),
  event_type    text,
  correlation   text,
  -- Only events whose transaction is NOT visible in this snapshot count (committed after it).
  lower_bound   pg_snapshot,
  resume_at     timestamptz,
  timeout_at    timestamptz,
  state         text NOT NULL DEFAULT 'open' CHECK (state IN ('open','matched','elapsed','timed_out','cancelled')),
  matched_event bigint,
  created_at    timestamptz NOT NULL DEFAULT now(),
  resolved_at   timestamptz,
  UNIQUE (run_id, node_id, iteration),
  CONSTRAINT run_wait_shape CHECK (
    (kind = 'wait' AND resume_at IS NOT NULL AND event_type IS NULL AND correlation IS NULL)
    OR (kind = 'wait_for' AND event_type IS NOT NULL AND correlation IS NOT NULL AND lower_bound IS NOT NULL AND timeout_at IS NOT NULL)),
  CONSTRAINT run_wait_resolved CHECK ((state = 'open') = (resolved_at IS NULL))
);
CREATE INDEX run_wait_match_idx ON run_wait (correlation, event_type) WHERE state = 'open';
CREATE INDEX run_wait_open_idx ON run_wait (created_at) WHERE state = 'open';

-- The event side of wait_for: each producer (record events, approvals, inbound events) offers
-- one row per correlation, in its own transaction, with a match job (§8.7: both orders).
CREATE TABLE wait_event (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  event_type    text NOT NULL,
  correlation   text NOT NULL,
  payload       jsonb NOT NULL DEFAULT '{}',
  txid          xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX wait_event_match_idx ON wait_event (correlation, event_type, id);
CREATE INDEX wait_event_created_idx ON wait_event (created_at);

-- One row per action executed (§8.8). Local adapters write it in the node's checkpoint
-- transaction (exactly once); remote adapters commit `sending` before the call.
CREATE TABLE effect (
  id               text PRIMARY KEY,         -- run_id:node_id:iteration
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  run_id           uuid NOT NULL REFERENCES automation_run(id),
  node_id          text NOT NULL,
  iteration        integer NOT NULL,
  action_kind      text NOT NULL,
  guarantee        text NOT NULL CHECK (guarantee IN ('exactly_once','at_least_once_reconcilable','at_least_once','at_most_once_uncertain')),
  state            text NOT NULL CHECK (state IN ('pending','sending','sent','succeeded','failed','uncertain','simulated')),
  remote_ref       text,
  attempts         integer NOT NULL DEFAULT 1 CHECK (attempts >= 1),
  output           jsonb,
  error            text,
  retention_until  timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, node_id, iteration)
);
CREATE INDEX effect_state_idx ON effect (state) WHERE state IN ('sending','uncertain');

-- assign → round_robin(team): the last person each (automation, field, team) handed work to.
CREATE TABLE automation_assign_cursor (
  automation_id      uuid NOT NULL REFERENCES automation(id),
  field_id           uuid NOT NULL REFERENCES field(id),
  team_id            uuid NOT NULL REFERENCES team(id),
  last_principal_id  uuid NOT NULL REFERENCES principal(id),
  PRIMARY KEY (automation_id, field_id, team_id)
);

-- record.field_matches fires on the transition INTO a match: the last seen state per record.
CREATE TABLE automation_match_state (
  automation_id  uuid NOT NULL REFERENCES automation(id),
  record_id      uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  matched        boolean NOT NULL,
  PRIMARY KEY (automation_id, record_id)
);

-- ── notifications written by the `notify` action ───────────────────────────
-- An automation's notice is anchored on the record's latest event (for ordering), names its
-- automation as the actor, carries its message, and is unique per effect and recipient.
ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('mention','assigned','comment_on_followed','stage_changed_on_followed','automation'));
ALTER TABLE notification ADD COLUMN message text, ADD COLUMN actor_id uuid REFERENCES principal(id), ADD COLUMN effect_id text;
ALTER TABLE notification ADD CONSTRAINT notification_automation_shape
  CHECK ((kind = 'automation') = (effect_id IS NOT NULL AND message IS NOT NULL AND actor_id IS NOT NULL));
ALTER TABLE notification DROP CONSTRAINT notification_recipient_id_event_id_key;
CREATE UNIQUE INDEX notification_event_uq ON notification (recipient_id, event_id) WHERE effect_id IS NULL;
CREATE UNIQUE INDEX notification_effect_uq ON notification (recipient_id, effect_id) WHERE effect_id IS NOT NULL;
