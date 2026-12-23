-- Analytics (B2), countries and regions (DESIGN 2A.2, 14 A1): the country (and, when a site asks, the region) a
-- visitor's address belongs to, looked up in DB-IP's free file in memory and the address dropped. Counted per site
-- and day, per Growth page and per blog target; a visit row already has its country and region.

-- "Do not look up countries" (off by default), and read regions too (off: they need DB-IP's larger City Lite file).
ALTER TABLE tracked_sites
  ADD COLUMN no_countries boolean NOT NULL DEFAULT false,
  ADD COLUMN regions boolean NOT NULL DEFAULT false;

-- The city file's month, beside the country file's (0470).
ALTER TABLE analytics_settings
  ADD COLUMN geo_city_month text CONSTRAINT analytics_settings_geo_city_month_check CHECK (geo_city_month ~ '^\d{4}-\d{2}$');

-- A region is the file's ISO code where it has one, else its English name.
ALTER TABLE site_visit_rows DROP CONSTRAINT site_visit_rows_region_check;
ALTER TABLE site_visit_rows ADD CONSTRAINT site_visit_rows_region_check CHECK (char_length(region) <= 80);

CREATE TABLE site_country_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  country text NOT NULL CONSTRAINT site_country_days_country_check CHECK (country ~ '^([A-Z]{2})?$'),
  region text NOT NULL DEFAULT '' CONSTRAINT site_country_days_region_check CHECK (char_length(region) <= 80),
  views integer NOT NULL DEFAULT 0 CONSTRAINT site_country_days_views_check CHECK (views >= 0),
  visitors integer NOT NULL DEFAULT 0 CONSTRAINT site_country_days_visitors_check CHECK (visitors >= 0),
  visits integer NOT NULL DEFAULT 0 CONSTRAINT site_country_days_visits_check CHECK (visits >= 0),
  bounces integer NOT NULL DEFAULT 0 CONSTRAINT site_country_days_bounces_check CHECK (bounces >= 0),
  visit_seconds bigint NOT NULL DEFAULT 0 CONSTRAINT site_country_days_visit_seconds_check CHECK (visit_seconds >= 0),
  PRIMARY KEY (site_id, day, country, region)
);

CREATE TABLE page_country_days (
  page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  day date NOT NULL,
  country text NOT NULL CONSTRAINT page_country_days_country_check CHECK (country ~ '^([A-Z]{2})?$'),
  region text NOT NULL DEFAULT '' CONSTRAINT page_country_days_region_check CHECK (char_length(region) <= 80),
  views integer NOT NULL DEFAULT 0 CONSTRAINT page_country_days_views_check CHECK (views >= 0),
  visitors integer NOT NULL DEFAULT 0 CONSTRAINT page_country_days_visitors_check CHECK (visitors >= 0),
  PRIMARY KEY (page_id, day, country, region)
);

CREATE TABLE blog_country_days (
  target text NOT NULL CONSTRAINT blog_country_days_target_check CHECK (char_length(target) BETWEEN 1 AND 64),
  day date NOT NULL,
  country text NOT NULL CONSTRAINT blog_country_days_country_check CHECK (country ~ '^([A-Z]{2})?$'),
  region text NOT NULL DEFAULT '' CONSTRAINT blog_country_days_region_check CHECK (char_length(region) <= 80),
  views integer NOT NULL DEFAULT 0 CONSTRAINT blog_country_days_views_check CHECK (views >= 0),
  visitors integer NOT NULL DEFAULT 0 CONSTRAINT blog_country_days_visitors_check CHECK (visitors >= 0),
  PRIMARY KEY (target, day, country, region)
);
