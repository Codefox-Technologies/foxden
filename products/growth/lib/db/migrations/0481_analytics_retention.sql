-- Analytics (B2), retention (DESIGN 9, 14 C, step 10): of the browsers or people who first came in a week or a month,
-- how many came back in each one after. Worked out nightly (`analytics.retention`, 03:30 UTC) from remembered visits
-- and touches, for one site or all (`site_id` null; people's cohorts are all sites'), by any visit, each live goal
-- (`goal:<id>`), an email click or a sign-up (people). `after` 0 is the cohort itself (`back` its size); 1 to 12 the
-- periods after. A page reads at most 52 cohorts by 12 periods; the housekeeping deletes cohorts older than the
-- visits' keeping period.

CREATE TABLE retention_cohorts (
  site_id text REFERENCES tracked_sites(id) ON DELETE CASCADE,
  who text NOT NULL CONSTRAINT retention_cohorts_who_check CHECK (who IN ('browsers', 'people')),
  back_by text NOT NULL CONSTRAINT retention_cohorts_back_by_check CHECK (back_by IN ('visit', 'click', 'signup') OR back_by ~ '^goal:[A-Za-z0-9_]{1,40}$'),
  grain text NOT NULL CONSTRAINT retention_cohorts_grain_check CHECK (grain IN ('week', 'month')),
  cohort_start date NOT NULL,
  after smallint NOT NULL CONSTRAINT retention_cohorts_after_check CHECK (after BETWEEN 0 AND 12),
  size integer NOT NULL CONSTRAINT retention_cohorts_size_check CHECK (size >= 0),
  back integer NOT NULL CONSTRAINT retention_cohorts_back_check CHECK (back >= 0 AND back <= size),
  built_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT retention_cohorts_people_check CHECK (who = 'browsers' OR site_id IS NULL),
  CONSTRAINT retention_cohorts_people_back_check CHECK (who = 'people' OR back_by NOT IN ('click', 'signup'))
);
CREATE UNIQUE INDEX retention_cohorts_key ON retention_cohorts (coalesce(site_id, ''), who, back_by, grain, cohort_start, after);
