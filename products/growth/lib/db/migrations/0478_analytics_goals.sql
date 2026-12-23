-- Analytics (B2), goals (DESIGN 6, 14 B): what visitors do that matters. A goal is an action happening (by its name,
-- and optionally one property's value), a page viewed (a path, `*` only at its end), or a sign-up made (on any form or
-- one), on one site or all; worth nothing, a fixed amount, or the value the action carries. At most 50 live (the code's
-- rule). Each kind's columns are paired both ways with `IS NOT NULL`, so no check passes as NULL.

CREATE TABLE goals (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT goals_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  site_id text REFERENCES tracked_sites(id) ON DELETE CASCADE,
  kind text NOT NULL CONSTRAINT goals_kind_check CHECK (kind IN ('event', 'page', 'signup')),
  event_name text CONSTRAINT goals_event_name_check CHECK (char_length(event_name) BETWEEN 1 AND 60),
  prop_key text CONSTRAINT goals_prop_key_check CHECK (prop_key ~ '^[a-z0-9_]{1,40}$'),
  prop_value text CONSTRAINT goals_prop_value_check CHECK (char_length(prop_value) BETWEEN 1 AND 100),
  path_pattern text CONSTRAINT goals_path_pattern_check CHECK (char_length(path_pattern) BETWEEN 1 AND 300 AND left(path_pattern, 1) = '/' AND strpos(rtrim(path_pattern, '*'), '*') = 0),
  form_id text REFERENCES forms(id) ON DELETE CASCADE,
  value_kind text NOT NULL DEFAULT 'none' CONSTRAINT goals_value_kind_check CHECK (value_kind IN ('none', 'fixed', 'event')),
  value_minor bigint CONSTRAINT goals_value_minor_check CHECK (value_minor >= 0 AND value_minor <= 100000000000),
  currency text CONSTRAINT goals_currency_check CHECK (currency ~ '^[A-Z]{3}$'),
  position integer NOT NULL DEFAULT 0,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT goals_event_pair CHECK ((kind = 'event') = (event_name IS NOT NULL)),
  CONSTRAINT goals_page_pair CHECK ((kind = 'page') = (path_pattern IS NOT NULL)),
  CONSTRAINT goals_form_pair CHECK (form_id IS NULL OR kind = 'signup'),
  CONSTRAINT goals_prop_pair CHECK ((prop_key IS NULL) = (prop_value IS NULL) AND (prop_key IS NULL OR kind = 'event')),
  CONSTRAINT goals_fixed_pair CHECK ((value_kind = 'fixed') = (value_minor IS NOT NULL) AND (value_kind = 'fixed') = (currency IS NOT NULL)),
  CONSTRAINT goals_event_value_pair CHECK (value_kind <> 'event' OR kind = 'event')
);
CREATE INDEX goals_live_idx ON goals (position, created_at) WHERE archived_at IS NULL;
