-- Revenue (lib/revenue/buffer.ts): what the collector counts on the company's own sites, with nothing about any
-- visitor. Pages opened per site, UTC day, host and path (at most 1,000 paths a site a day; the rest are `other`), and
-- where visits came from per site, day and source (the campaign tags, the referring host, an ad click id's kind; at most
-- 200 combinations a site a day; the rest are `other`), each with its page views and its arrivals (a page opened from
-- another site, a link or an address typed in). Events the collector did not count, per reason and day, so a site's
-- page can say why. Kept as long as the site is (archived sites keep their counts). No row names a visitor.

CREATE TABLE site_page_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  host text NOT NULL CONSTRAINT site_page_days_host_check CHECK (char_length(host) <= 253),
  path text NOT NULL CONSTRAINT site_page_days_path_check CHECK (char_length(path) BETWEEN 1 AND 300),
  views integer NOT NULL DEFAULT 0 CONSTRAINT site_page_days_views_check CHECK (views >= 0),
  arrivals integer NOT NULL DEFAULT 0 CONSTRAINT site_page_days_arrivals_check CHECK (arrivals >= 0),
  PRIMARY KEY (site_id, day, host, path)
);

CREATE TABLE site_source_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  source text NOT NULL DEFAULT '' CONSTRAINT site_source_days_source_check CHECK (char_length(source) <= 60),
  medium text NOT NULL DEFAULT '' CONSTRAINT site_source_days_medium_check CHECK (char_length(medium) <= 60),
  campaign text NOT NULL DEFAULT '' CONSTRAINT site_source_days_campaign_check CHECK (char_length(campaign) <= 60),
  content text NOT NULL DEFAULT '' CONSTRAINT site_source_days_content_check CHECK (char_length(content) <= 60),
  term text NOT NULL DEFAULT '' CONSTRAINT site_source_days_term_check CHECK (char_length(term) <= 60),
  referrer_host text NOT NULL DEFAULT '' CONSTRAINT site_source_days_referrer_host_check CHECK (char_length(referrer_host) <= 253),
  click_kind text NOT NULL DEFAULT '' CONSTRAINT site_source_days_click_kind_check CHECK (click_kind IN ('', 'gclid', 'gbraid', 'wbraid', 'dclid', 'msclkid', 'li_fat_id', 'ttclid', 'fbclid')),
  views integer NOT NULL DEFAULT 0 CONSTRAINT site_source_days_views_check CHECK (views >= 0),
  arrivals integer NOT NULL DEFAULT 0 CONSTRAINT site_source_days_arrivals_check CHECK (arrivals >= 0),
  PRIMARY KEY (site_id, day, source, medium, campaign, content, term, referrer_host, click_kind)
);

CREATE TABLE site_drop_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  reason text NOT NULL CONSTRAINT site_drop_days_reason_check CHECK (reason IN ('off', 'origin', 'program', 'prefetch', 'limit', 'busy', 'shape')),
  dropped integer NOT NULL DEFAULT 0 CONSTRAINT site_drop_days_dropped_check CHECK (dropped >= 0),
  PRIMARY KEY (site_id, day, reason)
);
