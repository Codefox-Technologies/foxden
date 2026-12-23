-- Analytics (B2), paths (DESIGN 8, 14 C, step 8): what people do next, or did before, around a page or an action.
--
-- The digest (`analytics.digest`, every five minutes) reads each closed visit row once and keeps its windows: up to
-- seven steps from each position of the visit (a page's path, or `e:` and an action's name), whether the window starts
-- the visit and whether it reaches its end, and how many visits had it, by site and day. At most 2,000 kinds of window a
-- site a day; the rest are counted under one window, `{other}`. Folded by month into `path_months` as the counts are.
-- A visit row's `digested` is the digest's once-only mark (a row is read again after a late commit, and skipped).
-- `analytics_cursors` holds where the digest's readers of revenue's tables have got to (its visits, and for funnels,
-- touches and deals), each read again a day back so a late commit is not missed.

CREATE TABLE path_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  steps text[] NOT NULL CONSTRAINT path_days_steps_check CHECK (cardinality(steps) BETWEEN 1 AND 7),
  at_start boolean NOT NULL,
  at_end boolean NOT NULL,
  visits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, day, steps, at_start, at_end)
);
CREATE INDEX path_days_first_idx ON path_days (site_id, (steps[1]), day);

CREATE TABLE path_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT path_months_month_check CHECK (extract(day FROM month) = 1),
  steps text[] NOT NULL CONSTRAINT path_months_steps_check CHECK (cardinality(steps) BETWEEN 1 AND 7),
  at_start boolean NOT NULL,
  at_end boolean NOT NULL,
  visits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, steps, at_start, at_end)
);

CREATE TABLE analytics_cursors (
  name text PRIMARY KEY CONSTRAINT analytics_cursors_name_check CHECK (name IN ('visits', 'touches', 'deals')),
  last_id bigint NOT NULL DEFAULT 0,
  last_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE site_visit_rows ADD COLUMN digested boolean NOT NULL DEFAULT false;
CREATE INDEX site_visit_rows_undigested_idx ON site_visit_rows (last_at) WHERE NOT digested;
