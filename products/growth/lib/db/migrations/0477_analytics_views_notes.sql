-- Analytics (B2), saved views and notes on the chart (DESIGN 5.4, 5.7, 14 B; the goals of 14 B are step 7's).
-- A view is a name, a scope, filters, a period and a comparison: its maker's own, or everyone's (no owner). A note is a
-- day and at most 140 characters, for one site or all, shown as a mark under Website's chart; removed, it is kept with
-- its time, never drawn again.

CREATE TABLE saved_views (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT saved_views_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  site_id text REFERENCES tracked_sites(id) ON DELETE CASCADE,
  scope text NOT NULL CONSTRAINT saved_views_scope_check CHECK (scope IN ('all', 'site', 'growth')),
  filters jsonb NOT NULL DEFAULT '[]' CONSTRAINT saved_views_filters_check CHECK (jsonb_typeof(filters) = 'array' AND jsonb_array_length(filters) <= 10),
  period text NOT NULL CONSTRAINT saved_views_period_check CHECK (char_length(period) BETWEEN 1 AND 40),
  compare text NOT NULL DEFAULT 'none' CONSTRAINT saved_views_compare_check CHECK (compare IN ('none', 'previous', 'year')),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT saved_views_site_scope CHECK ((scope = 'site') = (site_id IS NOT NULL))
);
CREATE INDEX saved_views_owner_idx ON saved_views (owner_id, name);

CREATE TABLE results_notes (
  id text PRIMARY KEY,
  day date NOT NULL,
  site_id text REFERENCES tracked_sites(id) ON DELETE CASCADE,
  text text NOT NULL CONSTRAINT results_notes_text_check CHECK (char_length(text) BETWEEN 1 AND 140),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_by text REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX results_notes_day_idx ON results_notes (day) WHERE removed_at IS NULL;
