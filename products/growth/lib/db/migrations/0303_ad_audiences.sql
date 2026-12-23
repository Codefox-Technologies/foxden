-- Audiences (lib/paid/audiences.ts, lib/paid/sync.ts): a segment kept in step with one or more ad accounts.
--
-- An audience is a draft until a person who can manage Growth releases it; then it keeps a copy of what was released
-- (`released`: the segment's rule tree as it was or the frozen segment's id, the kind, the destinations, the names
-- switch and the permission rule then in force) with its fingerprint, and every sync evaluates that copy, never the
-- segment as it is now. Each ad account it goes to is a destination; who is in each list at its platform is kept as
-- what was sent (hashes, or a company's name and domain), so a removal can be sent the same way, and only after the
-- platform accepted the batch. An erase clears `contact_id` and keeps the hashes until the platform confirmed the removal.

CREATE TABLE ad_audiences (
  id text PRIMARY KEY,
  name text NOT NULL,
  segment_id text NOT NULL REFERENCES segments(id),
  kind text NOT NULL CONSTRAINT ad_audiences_kind_check CHECK (kind IN ('people', 'companies')),
  send_names boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'draft' CONSTRAINT ad_audiences_state_check CHECK (state IN ('draft', 'waiting', 'live', 'paused', 'removed')),
  version integer NOT NULL DEFAULT 1,
  released jsonb,
  released_fingerprint text,
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  released_at timestamptz,
  -- The people the release counted (the ten-times guard reads it).
  released_count integer,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_by_agent boolean NOT NULL DEFAULT false,
  asked_at timestamptz,
  ask_note text,
  -- What the ask was for: starting, releasing new rules, or resuming.
  asked_for text CONSTRAINT ad_audiences_asked_for_check CHECK (asked_for IN ('start', 'new_rules', 'resume')),
  -- The fingerprint the asker saw.
  asked_fingerprint text,
  sent_back_reason text,
  sent_back_by text REFERENCES users(id) ON DELETE SET NULL,
  sent_back_at timestamptz,
  -- The ten-times guard paused it: the sentence the managers read.
  guarded_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX ad_audiences_waiting_idx ON ad_audiences (asked_at) WHERE asked_at IS NOT NULL;

CREATE TABLE ad_audience_destinations (
  audience_id text NOT NULL REFERENCES ad_audiences(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES ad_accounts(id),
  remote_list_id text,
  state text NOT NULL DEFAULT 'pending' CONSTRAINT ad_audience_destinations_state_check CHECK (state IN ('pending', 'sending', 'in_step', 'building', 'too_small', 'paused', 'failed', 'removed')),
  size_words text,
  size_value integer,
  size_read_at timestamptz,
  failure_kind text,
  -- The platform's words, trimmed, never a token.
  failure_detail text,
  -- When the "Paused or failing" notice for this destination and cause was written (once per cause).
  failure_told text,
  last_synced_at timestamptz,
  sync_requested_at timestamptz,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  PRIMARY KEY (audience_id, account_id)
);

-- Who is in each list at each platform, as the platform accepted it. member_key: the contact id, or for a company
-- audience its email domain. contact_id is cleared on erase; the hashes stay only until the removal is confirmed.
CREATE TABLE ad_audience_people (
  audience_id text NOT NULL,
  account_id text NOT NULL,
  member_key text NOT NULL,
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  -- What was sent, as the platform needs it to remove: {"em": "<hash>"} or {"companyName": .., "companyEmailDomain": ..}.
  sent jsonb NOT NULL,
  sent_at timestamptz NOT NULL,
  removing boolean NOT NULL DEFAULT false,
  removing_since timestamptz,
  PRIMARY KEY (audience_id, account_id, member_key),
  FOREIGN KEY (audience_id, account_id) REFERENCES ad_audience_destinations(audience_id, account_id) ON DELETE CASCADE
);
CREATE INDEX ad_audience_people_contact_idx ON ad_audience_people (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX ad_audience_people_removing_idx ON ad_audience_people (audience_id, account_id) WHERE removing;

CREATE TABLE ad_audience_runs (
  id text PRIMARY KEY,
  audience_id text NOT NULL REFERENCES ad_audiences(id) ON DELETE CASCADE,
  account_id text NOT NULL,
  why text NOT NULL CONSTRAINT ad_audience_runs_why_check CHECK (why IN ('release', 'daily', 'asked', 'removal', 'remake')),
  started_at timestamptz NOT NULL,
  finished_at timestamptz,
  added integer NOT NULL DEFAULT 0,
  removed integer NOT NULL DEFAULT 0,
  held integer NOT NULL DEFAULT 0,
  unusable integer NOT NULL DEFAULT 0,
  -- Counts by reason.
  left_out jsonb NOT NULL DEFAULT '{}'::jsonb,
  outcome text CONSTRAINT ad_audience_runs_outcome_check CHECK (outcome IN ('done', 'partial', 'failed', 'guarded')),
  failure_kind text
);
CREATE INDEX ad_audience_runs_idx ON ad_audience_runs (audience_id, started_at DESC);

-- People a tool changed who match a live audience, held for a person.
CREATE TABLE ad_audience_held (
  audience_id text NOT NULL REFERENCES ad_audiences(id) ON DELETE CASCADE,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  held_at timestamptz NOT NULL DEFAULT now(),
  let_in_by text REFERENCES users(id) ON DELETE SET NULL,
  let_in_at timestamptz,
  PRIMARY KEY (audience_id, contact_id)
);
