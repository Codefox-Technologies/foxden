-- Reports (round C, C3), a saved report (DESIGN 11, step 1): a question over one dataset of Growth's own tables, kept
-- as its definition only. Nothing a report answers is stored: every answer is read live from the owning areas' tables,
-- so their erasure, keeping periods and privacy words reach every report at once.
--
-- The definition names the dataset registry's ids (`lib/reports/datasets.ts`), never SQL: the dataset and every column,
-- filter, grouping and measure are read again against the registry each time the report is opened. `owner_id` null is
-- everyone's report; `period` is a named period, two days as `from:to`, or `viewer` (whoever opens it chooses).
-- `fingerprint` is of the definition, so a change is refused when the caller read an older one, and a share or a mail
-- that carries the report asks again when it changes (analytics' rule).

CREATE TABLE reports (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT reports_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  description text CONSTRAINT reports_description_check CHECK (char_length(description) <= 140),
  dataset text NOT NULL CONSTRAINT reports_dataset_check CHECK (dataset ~ '^[a-z_]{1,40}$'),
  columns jsonb NOT NULL CONSTRAINT reports_columns_check CHECK (jsonb_typeof(columns) = 'array' AND jsonb_array_length(columns) BETWEEN 1 AND 12),
  filters jsonb NOT NULL DEFAULT '[]' CONSTRAINT reports_filters_check CHECK (jsonb_typeof(filters) = 'array' AND jsonb_array_length(filters) <= 10),
  group_by jsonb NOT NULL DEFAULT '[]' CONSTRAINT reports_group_by_check CHECK (jsonb_typeof(group_by) = 'array' AND jsonb_array_length(group_by) <= 2),
  measures jsonb NOT NULL DEFAULT '["count"]' CONSTRAINT reports_measures_check CHECK (jsonb_typeof(measures) = 'array' AND jsonb_array_length(measures) BETWEEN 1 AND 4),
  sort jsonb,
  row_limit integer NOT NULL DEFAULT 50 CONSTRAINT reports_row_limit_check CHECK (row_limit IN (50, 100, 200)),
  period text NOT NULL DEFAULT '30d' CONSTRAINT reports_period_check CHECK (char_length(period) BETWEEN 1 AND 21),
  compare text NOT NULL DEFAULT 'none' CONSTRAINT reports_compare_check CHECK (compare IN ('none', 'previous', 'year')),
  chart text NOT NULL DEFAULT 'none' CONSTRAINT reports_chart_check CHECK (chart IN ('none', 'bars', 'time', 'stack')),
  viewers_may_filter boolean NOT NULL DEFAULT true,
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  state text NOT NULL DEFAULT 'live' CONSTRAINT reports_state_check CHECK (state IN ('live', 'archived')),
  fingerprint text NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT reports_archived_pair CHECK ((state = 'archived') = (archived_at IS NOT NULL))
);
CREATE INDEX reports_live_idx ON reports (owner_id, lower(name)) WHERE state = 'live';
CREATE INDEX reports_archived_idx ON reports (archived_at) WHERE state = 'archived';
