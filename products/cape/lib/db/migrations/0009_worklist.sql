-- Cape Calls — 0009: the missed-call and voicemail worklist (`02` v4 §4.11,
-- `03` §1.7). One item per inbound interaction that closed unserved with a
-- reason the worklist carries. Every state change is also an event in the log
-- (`worklist.*`), written in the same engine decision; this table is the
-- queryable projection that makes claiming exclusive.

CREATE TABLE worklist_items (
  id text PRIMARY KEY, -- wli_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL UNIQUE,
  number_id text REFERENCES numbers(id) ON DELETE SET NULL,
  kind text NOT NULL,
  reason text NOT NULL,
  segment_id text REFERENCES recording_segments(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'open',
  claimed_by text REFERENCES users(id) ON DELETE RESTRICT,
  claimed_at timestamptz,
  done_by text REFERENCES users(id) ON DELETE RESTRICT,
  done_at timestamptz,
  done_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT worklist_items_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT worklist_items_kind_check CHECK (kind IN ('voicemail', 'missed')),
  CONSTRAINT worklist_items_reason_check CHECK (reason IN ('closed-hours', 'no-agents', 'timed-out', 'outage', 'abandoned')),
  CONSTRAINT worklist_items_state_check CHECK (state IN ('open', 'claimed', 'done')),
  CONSTRAINT worklist_items_voicemail_has_segment CHECK ((kind = 'voicemail') = (segment_id IS NOT NULL)),
  -- Exclusive claim as a row fact: an open item has no holder, a claimed one
  -- exactly one, and a done one records who finished it.
  CONSTRAINT worklist_items_open_unclaimed CHECK (state <> 'open' OR (claimed_by IS NULL AND claimed_at IS NULL)),
  CONSTRAINT worklist_items_claimed_has_holder CHECK (state <> 'claimed' OR (claimed_by IS NOT NULL AND claimed_at IS NOT NULL)),
  CONSTRAINT worklist_items_done_has_closer CHECK ((state = 'done') = (done_by IS NOT NULL AND done_at IS NOT NULL)),
  CONSTRAINT worklist_items_note_bounded CHECK (done_note IS NULL OR char_length(done_note) <= 500)
);
CREATE INDEX worklist_items_tenant_state_idx ON worklist_items (tenant_id, state, created_at DESC);
