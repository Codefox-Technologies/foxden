-- Cape Calls — 0038: callbacks for me or the team (plan 03 P5, stage 3e).
--
-- A callback is a promise to call a number back at a time, booked at wrap-up ("Call back later"; an inbound "Follow
-- up" may book one too). It belongs to one agent (`owner_kind = 'user'`, offered only to her) or to the team
-- (`owner_kind = 'team'`, offered to anyone free). Its life:
--
--   pending ──(the engine's sweep, at due_at)──▶ due ──(an agent dials it: one decision, exclusive)──▶ dialled
--   dialled ──(the call ends unanswered, or its wrap-up leaves it open)──▶ due
--   dialled ──(its wrap-up marks it done)──▶ closed;  pending | due ──(Mark done; replaced by a later booking)──▶ closed
--
-- `zone` is the callee's IANA zone the time was booked in (`zone_source`: their number's country, or the line's zone
-- where the country has several). `requested`: the callee asked for this time — the `requested-time` evidence the
-- admission reads (plan 03 §3.4), which waives the SA sales profile only inside the slot around `due_at`
-- (`lib/outbound/callbacks.ts`). `purpose` is the kind of call it will be, taken from the call it was booked on.
-- Every change is also a `callback.*` event on that call's log; rows are never deleted.

CREATE TABLE callbacks (
  id text PRIMARY KEY, -- cbk_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  -- The call it was booked on (its wrap-up), and the number and line to call back on.
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  e164 text NOT NULL,
  number_id text REFERENCES numbers(id) ON DELETE RESTRICT,
  purpose text NOT NULL,
  owner_kind text NOT NULL,
  owner_user_id text REFERENCES users(id) ON DELETE RESTRICT,
  due_at timestamptz NOT NULL,
  zone text NOT NULL,
  zone_source text NOT NULL,
  requested boolean NOT NULL DEFAULT false,
  note text,
  state text NOT NULL DEFAULT 'pending',
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  due_marked_at timestamptz,
  -- The agent calling it now (state `dialled`), and the last call it was dialled on.
  taken_by text REFERENCES users(id) ON DELETE RESTRICT,
  taken_at timestamptz,
  dialled_interaction_id text REFERENCES interactions(id) ON DELETE RESTRICT,
  attempts smallint NOT NULL DEFAULT 0,
  closed_at timestamptz,
  closed_by text REFERENCES users(id) ON DELETE RESTRICT,
  close_reason text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT callbacks_e164 CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT callbacks_purpose CHECK (purpose IN ('reply', 'service', 'sales')),
  CONSTRAINT callbacks_owner_kind CHECK (owner_kind IN ('user', 'team')),
  CONSTRAINT callbacks_owner CHECK ((owner_kind = 'user') = (owner_user_id IS NOT NULL)),
  CONSTRAINT callbacks_zone_source CHECK (zone_source IN ('number', 'line')),
  CONSTRAINT callbacks_note CHECK (note IS NULL OR length(note) <= 500),
  CONSTRAINT callbacks_state CHECK (state IN ('pending', 'due', 'dialled', 'closed')),
  CONSTRAINT callbacks_due_marked CHECK (state = 'pending' OR due_marked_at IS NOT NULL OR state = 'closed'),
  CONSTRAINT callbacks_taken CHECK ((state = 'dialled') = (taken_by IS NOT NULL AND taken_at IS NOT NULL)),
  CONSTRAINT callbacks_dialled_call CHECK (state <> 'dialled' OR dialled_interaction_id IS NOT NULL),
  CONSTRAINT callbacks_closed CHECK ((state = 'closed') = (closed_at IS NOT NULL AND close_reason IS NOT NULL)),
  CONSTRAINT callbacks_close_reason CHECK (close_reason IS NULL OR close_reason IN ('done', 'called', 'replaced')),
  CONSTRAINT callbacks_attempts CHECK (attempts >= 0)
);
-- The sweep reads pending callbacks by time; the console reads open ones by owner.
CREATE INDEX callbacks_pending_due_idx ON callbacks (due_at) WHERE state = 'pending';
CREATE INDEX callbacks_open_idx ON callbacks (tenant_id, owner_kind, owner_user_id, due_at) WHERE state <> 'closed';
CREATE INDEX callbacks_dialled_call_idx ON callbacks (dialled_interaction_id) WHERE dialled_interaction_id IS NOT NULL;
-- One open booking per call it was booked on: a corrected wrap-up replaces it (the old one closes `replaced`).
CREATE UNIQUE INDEX callbacks_one_open_per_call_idx ON callbacks (interaction_id) WHERE state IN ('pending', 'due');

-- A callback's facts — who booked it, on which call, for which number — never change after it is written.
CREATE FUNCTION callbacks_provenance() RETURNS trigger AS $$
BEGIN
  IF (NEW.id, NEW.tenant_id, NEW.client_id, NEW.interaction_id, NEW.e164, NEW.purpose, NEW.created_by, NEW.created_at)
    IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.client_id, OLD.interaction_id, OLD.e164, OLD.purpose, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a callback''s provenance never changes';
  END IF;
  IF OLD.state = 'closed' THEN
    RAISE EXCEPTION 'a closed callback is history';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER callbacks_provenance_trg BEFORE UPDATE ON callbacks FOR EACH ROW EXECUTE FUNCTION callbacks_provenance();
CREATE FUNCTION callbacks_no_delete() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'callbacks are never deleted';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER callbacks_no_delete_trg BEFORE DELETE ON callbacks FOR EACH ROW EXECUTE FUNCTION callbacks_no_delete();
