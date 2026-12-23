-- Reports (round C, C3), boards (DESIGN 7 and 11, step 5): a name and an ordered list of cards on one page for one
-- period, kept as a definition only. A card names a saved report (`report_id`) and is answered at each look with the
-- looker's own rights, so nothing a report answers is stored here; a card over a report since archived or removed is
-- drawn as a sentence. `owner_id` null is everyone's board; `period` is a named period or two days as `from:to`.
-- `fingerprint` is of the definition, so a change is refused when the caller read an older one. `opened_at` is the
-- list's "last opened" (a look, not an activity entry).

CREATE TABLE boards (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT boards_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  description text CONSTRAINT boards_description_check CHECK (char_length(description) <= 140),
  cards jsonb NOT NULL DEFAULT '[]' CONSTRAINT boards_cards_check CHECK (jsonb_typeof(cards) = 'array' AND jsonb_array_length(cards) <= 20),
  period text NOT NULL DEFAULT '30d' CONSTRAINT boards_period_check CHECK (char_length(period) BETWEEN 1 AND 21),
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'live' CONSTRAINT boards_state_check CHECK (state IN ('live', 'archived')),
  fingerprint text NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  opened_at timestamptz,
  archived_at timestamptz,
  CONSTRAINT boards_archived_pair CHECK ((state = 'archived') = (archived_at IS NOT NULL))
);
CREATE INDEX boards_live_idx ON boards (owner_id, lower(name)) WHERE state = 'live';
CREATE INDEX boards_archived_idx ON boards (archived_at) WHERE state = 'archived';
