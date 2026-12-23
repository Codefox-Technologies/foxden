-- Analytics (B2), funnels (DESIGN 7, 14 C, step 9): who moved through ordered steps, worked out ahead of any page view.
--
-- A visit funnel follows every counted visit (one visit, the default) or a remembered browser (a longer window); a
-- people funnel follows a known person, and may also step on their sign-ups, email clicks, survey answers and Fennec
-- deals. Steps are 2 to 8 (`readFunnel` reads them); at most 30 live (the code's rule). `fingerprint` is what the funnel
-- asks; `built_fingerprint` what its entries answer, and `built_steps` the steps they were built for: a change rebuilds
-- them (`analytics.funnel_build`, its progress in `build_progress`), and the page shows the old figures, under the old
-- steps, meanwhile.
--
-- `funnel_entries` holds one row per entry: the entrant (a visit row, a remembered browser or a person, each column
-- paired with its kind), when it entered, the furthest step reached, each step's time, and what it had when it entered
-- (its source tuple, device and country), so a page sums a year of a busy site in one statement. Each entry names the
-- fingerprint it answers: a page reads the built one's while a rebuild writes the new one's beside them, and the old
-- go when the rebuild is done.

CREATE TABLE funnels (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT funnels_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CONSTRAINT funnels_kind_check CHECK (kind IN ('visit', 'people')),
  site_id text REFERENCES tracked_sites(id) ON DELETE CASCADE,
  steps jsonb NOT NULL CONSTRAINT funnels_steps_check CHECK (jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) BETWEEN 2 AND 8),
  window_minutes integer,
  order_mode text NOT NULL DEFAULT 'in_order' CONSTRAINT funnels_order_mode_check CHECK (order_mode IN ('in_order', 'strict', 'first_last')),
  fingerprint text NOT NULL,
  built_fingerprint text,
  built_steps jsonb,
  built_at timestamptz,
  build_progress smallint CONSTRAINT funnels_build_progress_check CHECK (build_progress BETWEEN 0 AND 100),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT funnels_window_check CHECK (
    (kind = 'visit' AND (window_minutes IS NULL OR window_minutes IN (60, 1440, 10080, 43200)))
    OR (kind = 'people' AND window_minutes IS NOT NULL AND window_minutes IN (10080, 43200, 129600, 172800, 259200, 525600))),
  CONSTRAINT funnels_strict_check CHECK (order_mode <> 'strict' OR kind = 'visit')
);
CREATE INDEX funnels_live_idx ON funnels (created_at) WHERE archived_at IS NULL;

CREATE TABLE funnel_entries (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  funnel_id text NOT NULL REFERENCES funnels(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  entrant_kind text NOT NULL CONSTRAINT funnel_entries_kind_check CHECK (entrant_kind IN ('visit', 'browser', 'person')),
  visit_row_id bigint REFERENCES site_visit_rows(id) ON DELETE CASCADE,
  visitor_id text REFERENCES site_visitors(id) ON DELETE CASCADE,
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  entered_at timestamptz NOT NULL,
  reached smallint NOT NULL CONSTRAINT funnel_entries_reached_check CHECK (reached BETWEEN 1 AND 8),
  step_at timestamptz[] NOT NULL CONSTRAINT funnel_entries_step_at_check CHECK (cardinality(step_at) BETWEEN 2 AND 8),
  source text NOT NULL DEFAULT '',
  medium text NOT NULL DEFAULT '',
  campaign text NOT NULL DEFAULT '',
  referrer_host text NOT NULL DEFAULT '',
  click_kind text NOT NULL DEFAULT '',
  device text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT '',
  CONSTRAINT funnel_entries_visit_pair CHECK ((entrant_kind = 'visit') = (visit_row_id IS NOT NULL)),
  CONSTRAINT funnel_entries_browser_pair CHECK ((entrant_kind = 'browser') = (visitor_id IS NOT NULL)),
  CONSTRAINT funnel_entries_person_pair CHECK ((entrant_kind = 'person') = (contact_id IS NOT NULL))
);
CREATE UNIQUE INDEX funnel_entries_entrant_key ON funnel_entries (funnel_id, fingerprint, entrant_kind, coalesce(visit_row_id::text, visitor_id, contact_id), entered_at);
CREATE INDEX funnel_entries_period_idx ON funnel_entries (funnel_id, fingerprint, entered_at);
CREATE INDEX funnel_entries_visitor_idx ON funnel_entries (visitor_id) WHERE visitor_id IS NOT NULL;
CREATE INDEX funnel_entries_contact_idx ON funnel_entries (contact_id) WHERE contact_id IS NOT NULL;

-- A remembered browser's actions, read by its id when its entries are worked out again.
CREATE INDEX tracked_events_visitor_idx ON tracked_events (visitor_id, at);
