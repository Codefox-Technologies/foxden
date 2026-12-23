-- Analytics (B2), a shared read-only Results link (DESIGN 11, 14 E, step 12): a page anyone with the link opens without
-- signing in, of the sections, funnels and periods its makers chose, in the company's brand.
--
-- The token is 32 random bytes: kept as its SHA-256 (`token_digest`, the lookup) and sealed with Growth's own key
-- (`token_sealed`, salt `growth.results_share`, the row's id as associated data) so a member can copy it again; never
-- logged. A tool's link waits for a person while the hold is on (`state` waiting); a tool's widening of a live one waits
-- beside it (`asked_change`, the whole shape it asks for) while the link keeps showing what was released. A release is
-- bound to the fingerprint the person read (`fingerprint`, of what waits). A password is the suite's one hash, its wrong
-- tries counted for the day. `results_share_days` is a bare count of views a day, nothing about a viewer.

CREATE TABLE results_shares (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT results_shares_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  token_digest text NOT NULL CONSTRAINT results_shares_token_digest_key UNIQUE,
  token_sealed text NOT NULL,
  site_id text REFERENCES tracked_sites(id) ON DELETE CASCADE,
  view_id text REFERENCES saved_views(id) ON DELETE RESTRICT,
  sections text[] NOT NULL CONSTRAINT results_shares_sections_check CHECK (cardinality(sections) BETWEEN 1 AND 8
    AND sections <@ ARRAY['traffic', 'pages', 'places', 'goals', 'funnels', 'paths', 'retention', 'revenue']::text[]),
  funnel_ids text[] NOT NULL DEFAULT '{}' CONSTRAINT results_shares_funnels_check CHECK (cardinality(funnel_ids) <= 10),
  periods text[] NOT NULL CONSTRAINT results_shares_periods_check CHECK (cardinality(periods) BETWEEN 1 AND 4 AND periods <@ ARRAY['7d', '30d', '90d', '12m']::text[]),
  fold_small boolean NOT NULL DEFAULT false,
  password_hash text,
  password_set_at timestamptz,
  password_misses integer NOT NULL DEFAULT 0,
  password_misses_on text,
  embed boolean NOT NULL DEFAULT false,
  ends_at timestamptz,
  state text NOT NULL CONSTRAINT results_shares_state_check CHECK (state IN ('waiting', 'live', 'ended', 'revoked')),
  fingerprint text NOT NULL,
  released_fingerprint text,
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  released_at timestamptz,
  asked_change jsonb,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT results_shares_ask_note_check CHECK (char_length(ask_note) <= 500),
  sent_back_note text CONSTRAINT results_shares_sent_back_note_check CHECK (char_length(sent_back_note) <= 500),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_by text REFERENCES users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  last_viewed_on date,
  CONSTRAINT results_shares_password_pair CHECK ((password_hash IS NULL) = (password_set_at IS NULL)),
  CONSTRAINT results_shares_funnels_pair CHECK (cardinality(funnel_ids) = 0 OR 'funnels' = ANY(sections)),
  CONSTRAINT results_shares_revoked_pair CHECK ((state = 'revoked') = (revoked_at IS NOT NULL))
);
CREATE INDEX results_shares_live_idx ON results_shares (ends_at) WHERE state = 'live';

CREATE TABLE results_share_days (
  share_id text NOT NULL REFERENCES results_shares(id) ON DELETE CASCADE,
  day date NOT NULL,
  views integer NOT NULL DEFAULT 0,
  PRIMARY KEY (share_id, day)
);
