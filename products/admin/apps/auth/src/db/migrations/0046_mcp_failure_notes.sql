-- 0046_mcp_failure_notes: what the team learned from an assistant's failed or refused calls.
--
-- Product owner, 13 Nov 2026: a failed call should be kept where it can be learned from and fixed in the next round
-- of tool work. `mcp_call_events` already keeps every call (it is never purged) and holds no content, by rule
-- (migration 0011). This table is the other half: one note per kind of failure, keyed by the product, the tool and
-- the error code the product reported, written by a person in the console (Assistants, Failures).
--
--  - `error_code` is '' for a failure that carried no code, so the key stays a plain primary key.
--  - `state`: `open` (to look at), `fixed` (a change shipped; the console says when it comes back after that) or
--    `expected` (a refusal or failure that is the system working, such as a limit someone set).
--  - `note`: the person's own words about the cause and the fix. Never a copy of a call's arguments or answer.
--
-- Additive only: one new table and two indexes, nothing existing changed. Never edit an applied migration; add a new file instead.

CREATE TABLE mcp_failure_notes (
  app        app_id NOT NULL,
  tool       text NOT NULL,
  error_code text NOT NULL DEFAULT '',
  state      text NOT NULL DEFAULT 'open',
  note       text NOT NULL DEFAULT '',
  updated_by text REFERENCES identities(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app, tool, error_code),
  CONSTRAINT mcp_failure_notes_state_ck CHECK (state IN ('open', 'fixed', 'expected')),
  CONSTRAINT mcp_failure_notes_note_len_ck CHECK (char_length(note) <= 2000)
);

-- The Failures page groups failed and refused calls by (app, tool, error_code) inside a time window.
CREATE INDEX IF NOT EXISTS mcp_call_events_failures_idx
  ON mcp_call_events (started_at)
  WHERE status <> 'succeeded';

-- The Activity log can be narrowed to one person: a product names its actor by its own user id, matched through
-- `app_identities` (app, external_user_id).
CREATE INDEX IF NOT EXISTS product_activity_actor_idx ON product_activity (app, actor_ref, at);
