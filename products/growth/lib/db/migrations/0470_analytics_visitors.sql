-- Analytics (B2), the visitor estimate (DESIGN 2A.1, 14 A1): a tracked site tells its visitors apart within one UTC
-- day by a code made from the site, the address and the browser string under the day's random salt, as Plausible does.
-- The salt is kept here for its own day only and deleted at the day's turn (the lead's L7, changed: a restart or a second
-- web process makes the same code, so a visitor coming back that day is not counted again). The code itself is never
-- written: each visit is one row of `site_visit_rows`, with no code and no address, carrying a day number (31 bits of
-- the code) that tells one day's visits of a visitor apart and means nothing once that day's salt is deleted.
--
-- "Count views only" (`views_only`) keeps a site as revenue counted it: views and arrivals, no code, no visit row.
-- `devices_after_yes` is step 5's (devices, browsers and systems only for visitors who said yes), off by default.

ALTER TABLE tracked_sites
  ADD COLUMN views_only boolean NOT NULL DEFAULT false,
  ADD COLUMN devices_after_yes boolean NOT NULL DEFAULT false;

-- Growth's own pages and the blog: the same two choices, and the country file's state (step 3), in one row.
CREATE TABLE analytics_settings (
  id text PRIMARY KEY DEFAULT 'default' CONSTRAINT analytics_settings_id_check CHECK (id = 'default'),
  pages_views_only boolean NOT NULL DEFAULT false,
  blog_views_only boolean NOT NULL DEFAULT false,
  pages_no_countries boolean NOT NULL DEFAULT false,
  blog_no_countries boolean NOT NULL DEFAULT false,
  geo_file_month text CONSTRAINT analytics_settings_geo_file_month_check CHECK (geo_file_month ~ '^\d{4}-\d{2}$'),
  geo_checked_at timestamptz,
  geo_trouble text CONSTRAINT analytics_settings_geo_trouble_check CHECK (char_length(geo_trouble) <= 300),
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO analytics_settings (id) VALUES ('default');

-- The day's salt: one row a UTC day, made at the first count of the day and deleted at the next day's first count (and
-- by the housekeeping, for a day nothing was counted on).
CREATE TABLE analytics_day_salts (
  day date PRIMARY KEY,
  salt bytea NOT NULL CONSTRAINT analytics_day_salts_salt_check CHECK (octet_length(salt) = 32),
  made_at timestamptz NOT NULL DEFAULT now()
);

-- A site's visitors, visits, one-page visits, visit seconds and pages per UTC day.
CREATE TABLE site_visitor_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  visitors integer NOT NULL DEFAULT 0 CONSTRAINT site_visitor_days_visitors_check CHECK (visitors >= 0),
  visits integer NOT NULL DEFAULT 0 CONSTRAINT site_visitor_days_visits_check CHECK (visits >= 0),
  bounces integer NOT NULL DEFAULT 0 CONSTRAINT site_visitor_days_bounces_check CHECK (bounces >= 0),
  visit_seconds bigint NOT NULL DEFAULT 0 CONSTRAINT site_visitor_days_visit_seconds_check CHECK (visit_seconds >= 0),
  pages integer NOT NULL DEFAULT 0 CONSTRAINT site_visitor_days_pages_check CHECK (pages >= 0),
  PRIMARY KEY (site_id, day)
);

-- Per page: the visitors who opened it that day, the visits that began there (and how many of those were one page, and
-- their seconds), and the visits that ended there.
ALTER TABLE site_page_days
  ADD COLUMN visitors integer NOT NULL DEFAULT 0 CONSTRAINT site_page_days_visitors_check CHECK (visitors >= 0),
  ADD COLUMN entries integer NOT NULL DEFAULT 0 CONSTRAINT site_page_days_entries_check CHECK (entries >= 0),
  ADD COLUMN entry_bounces integer NOT NULL DEFAULT 0 CONSTRAINT site_page_days_entry_bounces_check CHECK (entry_bounces >= 0),
  ADD COLUMN entry_seconds bigint NOT NULL DEFAULT 0 CONSTRAINT site_page_days_entry_seconds_check CHECK (entry_seconds >= 0),
  ADD COLUMN exits integer NOT NULL DEFAULT 0 CONSTRAINT site_page_days_exits_check CHECK (exits >= 0);

-- Per source (a visit's source is its first page's): its visitors, visits, one-page visits and seconds.
ALTER TABLE site_source_days
  ADD COLUMN visitors integer NOT NULL DEFAULT 0 CONSTRAINT site_source_days_visitors_check CHECK (visitors >= 0),
  ADD COLUMN visits integer NOT NULL DEFAULT 0 CONSTRAINT site_source_days_visits_check CHECK (visits >= 0),
  ADD COLUMN bounces integer NOT NULL DEFAULT 0 CONSTRAINT site_source_days_bounces_check CHECK (bounces >= 0),
  ADD COLUMN visit_seconds bigint NOT NULL DEFAULT 0 CONSTRAINT site_source_days_visit_seconds_check CHECK (visit_seconds >= 0);

-- One row a counted visit, with no code and no address: its pages in order with their seconds from the start, its
-- actions (step 5), where it came from, its country and device (steps 3 and 5), and, for a remembered browser, its
-- remembered visit (set to null when that visit goes, so the row stays and is anonymous again).
CREATE TABLE site_visit_rows (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  day_number integer NOT NULL CONSTRAINT site_visit_rows_day_number_check CHECK (day_number >= 0),
  started_at timestamptz NOT NULL,
  last_at timestamptz NOT NULL,
  -- The host the visit began on (a site may have several): what its first page's row in site_page_days is keyed by.
  host text NOT NULL CONSTRAINT site_visit_rows_host_check CHECK (char_length(host) <= 253),
  entry text NOT NULL CONSTRAINT site_visit_rows_entry_check CHECK (char_length(entry) BETWEEN 1 AND 300),
  exit text NOT NULL CONSTRAINT site_visit_rows_exit_check CHECK (char_length(exit) BETWEEN 1 AND 300),
  paths text[] NOT NULL CONSTRAINT site_visit_rows_paths_check CHECK (cardinality(paths) BETWEEN 1 AND 50),
  path_secs integer[] NOT NULL CONSTRAINT site_visit_rows_path_secs_check CHECK (cardinality(path_secs) = cardinality(paths)),
  actions text[] NOT NULL DEFAULT '{}' CONSTRAINT site_visit_rows_actions_check CHECK (cardinality(actions) <= 20),
  action_secs integer[] NOT NULL DEFAULT '{}' CONSTRAINT site_visit_rows_action_secs_check CHECK (cardinality(action_secs) = cardinality(actions)),
  pages integer NOT NULL CONSTRAINT site_visit_rows_pages_check CHECK (pages >= 1),
  seconds integer NOT NULL DEFAULT 0 CONSTRAINT site_visit_rows_seconds_check CHECK (seconds >= 0),
  bounced boolean NOT NULL,
  source text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_source_check CHECK (char_length(source) <= 60),
  medium text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_medium_check CHECK (char_length(medium) <= 60),
  campaign text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_campaign_check CHECK (char_length(campaign) <= 60),
  content text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_content_check CHECK (char_length(content) <= 60),
  term text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_term_check CHECK (char_length(term) <= 60),
  referrer_host text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_referrer_host_check CHECK (char_length(referrer_host) <= 253),
  click_kind text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_click_kind_check CHECK (click_kind IN ('', 'gclid', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'li_fat_id', 'ttclid', 'fbclid')),
  country text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_country_check CHECK (country ~ '^([A-Z]{2})?$'),
  region text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_region_check CHECK (char_length(region) <= 3),
  device text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_device_check CHECK (device IN ('', 'desktop', 'phone', 'tablet', 'other')),
  browser text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_browser_check CHECK (browser IN ('', 'chrome', 'safari', 'firefox', 'edge', 'samsung', 'opera', 'other')),
  os text NOT NULL DEFAULT '' CONSTRAINT site_visit_rows_os_check CHECK (os IN ('', 'windows', 'macos', 'ios', 'android', 'linux', 'chromeos', 'other')),
  visit_id bigint REFERENCES site_visits(id) ON DELETE SET NULL
);
-- A day's visits of one site (and, by the day number, one visitor's: the collector reads it after a restart).
CREATE INDEX site_visit_rows_day_idx ON site_visit_rows (site_id, day, day_number);
CREATE INDEX site_visit_rows_started_idx ON site_visit_rows (site_id, started_at);
CREATE INDEX site_visit_rows_visit_idx ON site_visit_rows (visit_id) WHERE visit_id IS NOT NULL;
CREATE INDEX site_visit_rows_paths_idx ON site_visit_rows USING gin (paths);

-- A new code past the day's 300,000 a server holds is counted as a page view only.
ALTER TABLE site_drop_days DROP CONSTRAINT site_drop_days_reason_check;
ALTER TABLE site_drop_days ADD CONSTRAINT site_drop_days_reason_check CHECK (reason IN ('off', 'origin', 'program', 'prefetch', 'limit', 'busy', 'shape', 'remember', 'estimate_full'));
