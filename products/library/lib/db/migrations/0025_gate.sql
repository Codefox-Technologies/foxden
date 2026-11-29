-- Library, 0025: the gate (docs/2026-10-30-library-design.md §11.4; products/library/docs/gate.md).
-- Between a room's visitors and its gated items stands its gate: an ordered list of steps its owner
-- chooses, from none to several (founder, 31 Oct). Each step is a kind, configured per room, and says whom
-- it opens the room for. A step's state is derived, never set by hand, and the gate fails closed.
--
-- 1. **`gate_steps`.** A room's steps in order: the kind, its configuration (validated by the kind's own
--    schema, lib/rooms/gate/steps), and whom it opens the room for (`everyone`, or `each_person`).
--    The kind is not a fixed list here, so a kind a later build added and a rollback forgot reads as
--    unknown, which is locked. Removing keeps the row: what people accepted or answered under it stays.
-- 2. **`gate_acceptances`.** Accept terms: the version of the text, its digest, the words agreed to, the
--    typed name, the address and whether it was verified, the time. A record, not a signature.
-- 3. **`gate_verifications`.** Verify an email: the address a code proved, and when.
-- 4. **`gate_answers`.** Answer questions: each question as it was asked and its answer.
-- 5. **`gate_approvals`.** Owner approval: who asked, whom, and the decision (changed in place, audited).
-- 6. **`gate_states`.** The state a source outside Library last confirmed for a step (Corsac, Fennec:
--    phase 2's signing and deal-room work), for everyone or for one invitee: done or not, when the
--    source says it became so, when it was last confirmed, and the reconciliation's failures.
-- 7. **`gate_events`.** Each event a source sent, kept once by its own id, so a duplicate is absorbed
--    and an older one never undoes a newer state.
-- Built-in steps read their own records (2 to 5) at every view; only a source outside has a state to
-- keep and reconcile (6, 7).

CREATE TABLE gate_steps (
  id                  text PRIMARY KEY,                             -- gst_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  position            integer NOT NULL,
  kind                text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9-]{0,39}$'),
  config              jsonb NOT NULL DEFAULT '{}',
  opens_for           text NOT NULL CHECK (opens_for IN ('everyone','each_person')),
  created_by          text NOT NULL,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  removed_at          timestamptz,
  removed_by          text,
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, created_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, updated_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, removed_by) REFERENCES users (organisation_id, id),
  CONSTRAINT gate_steps_config_object CHECK (jsonb_typeof(config) = 'object'),
  CONSTRAINT gate_steps_removed_by_whom CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX gate_steps_room_idx ON gate_steps (room_id, position) WHERE removed_at IS NULL;

CREATE TABLE gate_acceptances (
  id                  text PRIMARY KEY,                             -- gac_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  step_id             text NOT NULL,
  invitee_id          text NOT NULL,
  page_id             text,                                         -- the terms' page; NULL once it has gone
  version_id          text,                                         -- the version accepted; NULL once purged
  version             integer NOT NULL,                             -- its number, kept when the row above goes
  text_sha256         text NOT NULL CHECK (text_sha256 ~ '^[0-9a-f]{64}$'),
  statement           text NOT NULL CHECK (length(statement) BETWEEN 1 AND 400),
  name                text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email               text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  email_verified      boolean NOT NULL,
  accepted_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, step_id) REFERENCES gate_steps (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE SET NULL (page_id),
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE SET NULL (version_id)
);
CREATE INDEX gate_acceptances_step_idx ON gate_acceptances (step_id, invitee_id, accepted_at DESC);

CREATE TABLE gate_verifications (
  id                  text PRIMARY KEY,                             -- gvf_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  step_id             text NOT NULL,
  invitee_id          text NOT NULL,
  email               text NOT NULL CHECK (email = lower(email) AND length(email) BETWEEN 3 AND 320),
  verified_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, step_id) REFERENCES gate_steps (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX gate_verifications_step_idx ON gate_verifications (step_id, invitee_id, verified_at DESC);

CREATE TABLE gate_answers (
  id                  text PRIMARY KEY,                             -- gan_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  step_id             text NOT NULL,
  invitee_id          text NOT NULL,
  answers             jsonb NOT NULL CHECK (jsonb_typeof(answers) = 'array'),  -- [{ id, label, value }], as asked
  answered_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, step_id) REFERENCES gate_steps (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE
);
CREATE INDEX gate_answers_step_idx ON gate_answers (step_id, invitee_id, answered_at DESC);

CREATE TABLE gate_approvals (
  id                  text PRIMARY KEY,                             -- gap_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  step_id             text NOT NULL,
  invitee_id          text NOT NULL,
  approver_id         text NOT NULL,                                -- whom it asked
  note                text CHECK (length(note) <= 600),             -- the visitor's, if any
  asked_at            timestamptz NOT NULL DEFAULT now(),
  decision            text CHECK (decision IN ('approved','declined')),
  decided_by          text,
  decided_at          timestamptz,
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, step_id) REFERENCES gate_steps (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, approver_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, decided_by) REFERENCES users (organisation_id, id),
  CONSTRAINT gate_approvals_decided_whole CHECK ((decision IS NULL) = (decided_by IS NULL) AND (decision IS NULL) = (decided_at IS NULL))
);
CREATE INDEX gate_approvals_step_idx ON gate_approvals (step_id, invitee_id, asked_at DESC);
CREATE INDEX gate_approvals_waiting_idx ON gate_approvals (organisation_id, approver_id) WHERE decision IS NULL;

CREATE TABLE gate_states (
  id                  text PRIMARY KEY,                             -- gss_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  step_id             text NOT NULL,
  invitee_id          text,                                         -- NULL: the step's state for everyone
  done                boolean NOT NULL DEFAULT false,
  why                 text CHECK (length(why) <= 80),               -- the source's word for it (completed, voided...)
  source_ref          text CHECK (length(source_ref) <= 200),       -- what it follows at the source (a document's id)
  source_at           timestamptz,                                  -- when the source says it became so; NULL before any fact
  confirmed_at        timestamptz,                                  -- when a fact last established or confirmed it; NULL: never
  attempted_at        timestamptz,                                  -- the last reconciliation tried
  failures            integer NOT NULL DEFAULT 0 CHECK (failures >= 0),  -- reconciliations failed in a row
  last_error          text CHECK (length(last_error) <= 300),
  last_error_at       timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, step_id) REFERENCES gate_steps (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  CONSTRAINT gate_states_one UNIQUE NULLS NOT DISTINCT (step_id, invitee_id)
);
-- The metrics' read and the schedule's (lib/ops/metrics.ts, lib/rooms/gate/reconcile.ts): states by when they were last confirmed.
CREATE INDEX gate_states_confirmed_idx ON gate_states ((coalesce(confirmed_at, created_at)));

CREATE TABLE gate_events (
  id                  text PRIMARY KEY,                             -- gev_
  organisation_id     text NOT NULL,
  room_id             text NOT NULL,
  step_id             text NOT NULL,
  invitee_id          text,                                         -- NULL: for everyone
  source              text NOT NULL CHECK (source ~ '^[a-z][a-z0-9-]{0,39}$'),
  source_id           text NOT NULL CHECK (length(source_id) BETWEEN 1 AND 200),
  done                boolean NOT NULL,
  occurred_at         timestamptz NOT NULL,
  received_at         timestamptz NOT NULL DEFAULT now(),
  applied             boolean NOT NULL,                             -- false: older than the state it found, so it changed nothing
  data                jsonb,
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, step_id) REFERENCES gate_steps (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  UNIQUE (step_id, source, source_id)
);
