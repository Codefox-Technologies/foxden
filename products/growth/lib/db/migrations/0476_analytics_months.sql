-- Analytics (B2), the month twins (DESIGN 5.1, 14 D): each day table's month, written by `analytics.fold_months` on the
-- first of each month for the month before (and again for any month asked), so a year is twelve month reads and its
-- ragged ends, never 365 days. The days stay the record: a twin can be made again at any time. A twin holds at most
-- 5,000 rows a site a month, by the month's own order; the rest is the table's `other`. `analytics_month_folds` names
-- the months folded, so a reader takes a month from its twin only once the whole month is there.

CREATE TABLE analytics_month_folds (
  month date PRIMARY KEY CONSTRAINT analytics_month_folds_month_check CHECK (month = date_trunc('month', month)::date),
  folded_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE site_page_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_page_months_month_check CHECK (month = date_trunc('month', month)::date),
  host text NOT NULL DEFAULT '',
  path text NOT NULL,
  views integer NOT NULL DEFAULT 0,
  arrivals integer NOT NULL DEFAULT 0,
  visitors integer NOT NULL DEFAULT 0,
  entries integer NOT NULL DEFAULT 0,
  entry_bounces integer NOT NULL DEFAULT 0,
  entry_seconds bigint NOT NULL DEFAULT 0,
  exits integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, host, path)
);

CREATE TABLE site_source_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_source_months_month_check CHECK (month = date_trunc('month', month)::date),
  source text NOT NULL DEFAULT '',
  medium text NOT NULL DEFAULT '',
  campaign text NOT NULL DEFAULT '',
  content text NOT NULL DEFAULT '',
  term text NOT NULL DEFAULT '',
  referrer_host text NOT NULL DEFAULT '',
  click_kind text NOT NULL DEFAULT '',
  views integer NOT NULL DEFAULT 0,
  arrivals integer NOT NULL DEFAULT 0,
  visitors integer NOT NULL DEFAULT 0,
  visits integer NOT NULL DEFAULT 0,
  bounces integer NOT NULL DEFAULT 0,
  visit_seconds bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, source, medium, campaign, content, term, referrer_host, click_kind)
);

CREATE TABLE site_landing_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_landing_months_month_check CHECK (month = date_trunc('month', month)::date),
  path text NOT NULL,
  source text NOT NULL DEFAULT '',
  medium text NOT NULL DEFAULT '',
  campaign text NOT NULL DEFAULT '',
  referrer_host text NOT NULL DEFAULT '',
  arrivals integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, path, source, medium, campaign, referrer_host)
);

CREATE TABLE site_device_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_device_months_month_check CHECK (month = date_trunc('month', month)::date),
  device text NOT NULL,
  browser text NOT NULL,
  os text NOT NULL,
  views integer NOT NULL DEFAULT 0,
  arrivals integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, device, browser, os)
);

CREATE TABLE site_event_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_event_months_month_check CHECK (month = date_trunc('month', month)::date),
  name text NOT NULL,
  kind text NOT NULL,
  currency text NOT NULL DEFAULT '',
  events integer NOT NULL DEFAULT 0,
  value_minor bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, name, currency)
);

CREATE TABLE site_event_page_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_event_page_months_month_check CHECK (month = date_trunc('month', month)::date),
  name text NOT NULL,
  path text NOT NULL,
  events integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, name, path)
);

CREATE TABLE site_event_source_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_event_source_months_month_check CHECK (month = date_trunc('month', month)::date),
  name text NOT NULL,
  source text NOT NULL DEFAULT '',
  medium text NOT NULL DEFAULT '',
  campaign text NOT NULL DEFAULT '',
  referrer_host text NOT NULL DEFAULT '',
  events integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, name, source, medium, campaign, referrer_host)
);

CREATE TABLE site_event_prop_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_event_prop_months_month_check CHECK (month = date_trunc('month', month)::date),
  name text NOT NULL,
  key text NOT NULL,
  value text NOT NULL,
  currency text NOT NULL DEFAULT '',
  events integer NOT NULL DEFAULT 0,
  value_minor bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, name, key, value, currency)
);

CREATE TABLE site_engagement_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_engagement_months_month_check CHECK (month = date_trunc('month', month)::date),
  path text NOT NULL,
  reports integer NOT NULL DEFAULT 0,
  engaged_ms bigint NOT NULL DEFAULT 0,
  scroll_25 integer NOT NULL DEFAULT 0,
  scroll_50 integer NOT NULL DEFAULT 0,
  scroll_75 integer NOT NULL DEFAULT 0,
  scroll_100 integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, path)
);

CREATE TABLE site_flow_months (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  month date NOT NULL CONSTRAINT site_flow_months_month_check CHECK (month = date_trunc('month', month)::date),
  from_path text NOT NULL,
  to_path text NOT NULL,
  n integer NOT NULL DEFAULT 0,
  PRIMARY KEY (site_id, month, from_path, to_path)
);
