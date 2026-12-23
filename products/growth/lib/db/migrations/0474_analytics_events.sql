-- Analytics (B2), what the collector counts beyond pages (DESIGN 4.6, 14 A): landings, devices, actions with their
-- pages, sources and properties, time on page and scroll, and the flows between pages; every table a count per site
-- and UTC day, with nothing about a visitor, kept as long as the site. A remembered browser's actions are rows of
-- `tracked_events`, kept with its visit. The drop reasons gain the caps' and the busy server's.

CREATE TABLE site_landing_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  path text NOT NULL CONSTRAINT site_landing_days_path_check CHECK (char_length(path) BETWEEN 1 AND 300),
  source text NOT NULL DEFAULT '' CONSTRAINT site_landing_days_source_check CHECK (char_length(source) <= 60),
  medium text NOT NULL DEFAULT '' CONSTRAINT site_landing_days_medium_check CHECK (char_length(medium) <= 60),
  campaign text NOT NULL DEFAULT '' CONSTRAINT site_landing_days_campaign_check CHECK (char_length(campaign) <= 60),
  referrer_host text NOT NULL DEFAULT '' CONSTRAINT site_landing_days_referrer_host_check CHECK (char_length(referrer_host) <= 253),
  arrivals integer NOT NULL DEFAULT 0 CONSTRAINT site_landing_days_arrivals_check CHECK (arrivals >= 0),
  PRIMARY KEY (site_id, day, path, source, medium, campaign, referrer_host)
);

CREATE TABLE site_device_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  device text NOT NULL CONSTRAINT site_device_days_device_check CHECK (device IN ('desktop', 'phone', 'tablet', 'other')),
  browser text NOT NULL CONSTRAINT site_device_days_browser_check CHECK (browser IN ('chrome', 'safari', 'firefox', 'edge', 'samsung', 'opera', 'other')),
  os text NOT NULL CONSTRAINT site_device_days_os_check CHECK (os IN ('windows', 'macos', 'ios', 'android', 'linux', 'chromeos', 'other')),
  views integer NOT NULL DEFAULT 0 CONSTRAINT site_device_days_views_check CHECK (views >= 0),
  arrivals integer NOT NULL DEFAULT 0 CONSTRAINT site_device_days_arrivals_check CHECK (arrivals >= 0),
  PRIMARY KEY (site_id, day, device, browser, os)
);

CREATE TABLE site_event_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  name text NOT NULL CONSTRAINT site_event_days_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
  kind text NOT NULL CONSTRAINT site_event_days_kind_check CHECK (kind IN ('custom', 'outbound', 'download', 'form', 'not_found')),
  currency text NOT NULL DEFAULT '' CONSTRAINT site_event_days_currency_check CHECK (currency ~ '^([A-Z]{3})?$'),
  events integer NOT NULL DEFAULT 0 CONSTRAINT site_event_days_events_check CHECK (events >= 0),
  value_minor bigint NOT NULL DEFAULT 0 CONSTRAINT site_event_days_value_minor_check CHECK (value_minor >= 0),
  PRIMARY KEY (site_id, day, name, currency)
);

CREATE TABLE site_event_page_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  name text NOT NULL CONSTRAINT site_event_page_days_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
  path text NOT NULL CONSTRAINT site_event_page_days_path_check CHECK (char_length(path) BETWEEN 1 AND 300),
  events integer NOT NULL DEFAULT 0 CONSTRAINT site_event_page_days_events_check CHECK (events >= 0),
  PRIMARY KEY (site_id, day, name, path)
);

-- An action's source is its visit's (the visitor estimate knows it for every counted visit).
CREATE TABLE site_event_source_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  name text NOT NULL CONSTRAINT site_event_source_days_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
  source text NOT NULL DEFAULT '' CONSTRAINT site_event_source_days_source_check CHECK (char_length(source) <= 60),
  medium text NOT NULL DEFAULT '' CONSTRAINT site_event_source_days_medium_check CHECK (char_length(medium) <= 60),
  campaign text NOT NULL DEFAULT '' CONSTRAINT site_event_source_days_campaign_check CHECK (char_length(campaign) <= 60),
  referrer_host text NOT NULL DEFAULT '' CONSTRAINT site_event_source_days_referrer_host_check CHECK (char_length(referrer_host) <= 253),
  events integer NOT NULL DEFAULT 0 CONSTRAINT site_event_source_days_events_check CHECK (events >= 0),
  PRIMARY KEY (site_id, day, name, source, medium, campaign, referrer_host)
);

CREATE TABLE site_event_prop_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  name text NOT NULL CONSTRAINT site_event_prop_days_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
  key text NOT NULL CONSTRAINT site_event_prop_days_key_check CHECK (key ~ '^[a-z0-9_]{1,40}$'),
  value text NOT NULL CONSTRAINT site_event_prop_days_value_check CHECK (char_length(value) <= 100),
  currency text NOT NULL DEFAULT '' CONSTRAINT site_event_prop_days_currency_check CHECK (currency ~ '^([A-Z]{3})?$'),
  events integer NOT NULL DEFAULT 0 CONSTRAINT site_event_prop_days_events_check CHECK (events >= 0),
  value_minor bigint NOT NULL DEFAULT 0 CONSTRAINT site_event_prop_days_value_minor_check CHECK (value_minor >= 0),
  PRIMARY KEY (site_id, day, name, key, value, currency)
);

CREATE TABLE site_engagement_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  path text NOT NULL CONSTRAINT site_engagement_days_path_check CHECK (char_length(path) BETWEEN 1 AND 300),
  reports integer NOT NULL DEFAULT 0 CONSTRAINT site_engagement_days_reports_check CHECK (reports >= 0),
  engaged_ms bigint NOT NULL DEFAULT 0 CONSTRAINT site_engagement_days_engaged_ms_check CHECK (engaged_ms >= 0),
  scroll_25 integer NOT NULL DEFAULT 0 CONSTRAINT site_engagement_days_scroll_25_check CHECK (scroll_25 >= 0),
  scroll_50 integer NOT NULL DEFAULT 0 CONSTRAINT site_engagement_days_scroll_50_check CHECK (scroll_50 >= 0),
  scroll_75 integer NOT NULL DEFAULT 0 CONSTRAINT site_engagement_days_scroll_75_check CHECK (scroll_75 >= 0),
  scroll_100 integer NOT NULL DEFAULT 0 CONSTRAINT site_engagement_days_scroll_100_check CHECK (scroll_100 >= 0),
  PRIMARY KEY (site_id, day, path)
);

CREATE TABLE site_flow_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  from_path text NOT NULL CONSTRAINT site_flow_days_from_path_check CHECK (char_length(from_path) BETWEEN 1 AND 300),
  to_path text NOT NULL CONSTRAINT site_flow_days_to_path_check CHECK (char_length(to_path) BETWEEN 1 AND 300),
  n integer NOT NULL DEFAULT 0 CONSTRAINT site_flow_days_n_check CHECK (n >= 0),
  PRIMARY KEY (site_id, day, from_path, to_path)
);

-- A remembered browser's actions: attached to its visit, joined to its person when the browser is; one row a beacon
-- (`origin`). `source` is the seam for a later server-side door (the owner's ruling of 5 Dec: none now).
CREATE TABLE tracked_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  visitor_id text NOT NULL REFERENCES site_visitors(id) ON DELETE CASCADE,
  visit_id bigint REFERENCES site_visits(id) ON DELETE CASCADE,
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  at timestamptz NOT NULL,
  name text NOT NULL CONSTRAINT tracked_events_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
  kind text NOT NULL CONSTRAINT tracked_events_kind_check CHECK (kind IN ('custom', 'outbound', 'download', 'form', 'not_found')),
  path text NOT NULL CONSTRAINT tracked_events_path_check CHECK (char_length(path) BETWEEN 1 AND 300),
  props jsonb NOT NULL DEFAULT '{}' CONSTRAINT tracked_events_props_check CHECK (octet_length(props::text) <= 1024),
  value_minor bigint CONSTRAINT tracked_events_value_minor_check CHECK (value_minor >= 0),
  currency text NOT NULL DEFAULT '' CONSTRAINT tracked_events_currency_check CHECK (currency ~ '^([A-Z]{3})?$'),
  source text NOT NULL DEFAULT 'site' CONSTRAINT tracked_events_source_check CHECK (source IN ('site')),
  origin text NOT NULL CONSTRAINT tracked_events_origin_key UNIQUE
);
CREATE INDEX tracked_events_visit_idx ON tracked_events (visit_id);
CREATE INDEX tracked_events_contact_idx ON tracked_events (contact_id, at) WHERE contact_id IS NOT NULL;
CREATE INDEX tracked_events_site_idx ON tracked_events (site_id, at);
CREATE INDEX tracked_events_at_idx ON tracked_events (at);

-- A remembered visit's seconds from its start for each path, and its device.
ALTER TABLE site_visits
  ADD COLUMN path_secs integer[] NOT NULL DEFAULT '{}',
  ADD COLUMN device text NOT NULL DEFAULT '' CONSTRAINT site_visits_device_check CHECK (device IN ('', 'desktop', 'phone', 'tablet', 'other')),
  ADD COLUMN browser text NOT NULL DEFAULT '' CONSTRAINT site_visits_browser_check CHECK (browser IN ('', 'chrome', 'safari', 'firefox', 'edge', 'samsung', 'opera', 'other')),
  ADD COLUMN os text NOT NULL DEFAULT '' CONSTRAINT site_visits_os_check CHECK (os IN ('', 'windows', 'macos', 'ios', 'android', 'linux', 'chromeos', 'other'));

-- The day's 300 names (`names`) and 500 properties (`props`) reached, and actions and time-on-page reports shed by a
-- busy server before pages are (`busy_events`, `busy_engagement`); 0470's `estimate_full` kept.
ALTER TABLE site_drop_days DROP CONSTRAINT site_drop_days_reason_check;
ALTER TABLE site_drop_days ADD CONSTRAINT site_drop_days_reason_check
  CHECK (reason IN ('off', 'origin', 'program', 'prefetch', 'limit', 'busy', 'shape', 'remember', 'estimate_full', 'names', 'props', 'busy_events', 'busy_engagement'));
