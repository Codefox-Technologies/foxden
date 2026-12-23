-- Analytics: the visits' per-day rollup the digest keeps (the lead's speed ruling, 6 Dec 2026). A visit row's cell is
-- the hash of what a filter can name without its pages (where it came from, its place, its device); each closed row is
-- added once by the digest to its site's day and cell: its visits, bounces, seconds and pages, and the day numbers of
-- its visitors (so a day's visitors under a filter are counted apart, never added across cells). Website's figures
-- under such filters read the cells (and the rows not yet digested); its page, action and entry tables read the rows
-- of the cells that match, by the rows' cell index.
CREATE TABLE site_visit_cells (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  cell bigint NOT NULL,
  source text NOT NULL,
  medium text NOT NULL,
  campaign text NOT NULL,
  content text NOT NULL,
  term text NOT NULL,
  referrer_host text NOT NULL,
  click_kind text NOT NULL,
  country text NOT NULL,
  region text NOT NULL,
  device text NOT NULL,
  browser text NOT NULL,
  os text NOT NULL,
  visits integer NOT NULL CONSTRAINT site_visit_cells_visits_check CHECK (visits >= 0),
  bounces integer NOT NULL CONSTRAINT site_visit_cells_bounces_check CHECK (bounces >= 0),
  seconds bigint NOT NULL CONSTRAINT site_visit_cells_seconds_check CHECK (seconds >= 0),
  pages bigint NOT NULL CONSTRAINT site_visit_cells_pages_check CHECK (pages >= 0),
  numbers integer[] NOT NULL,
  PRIMARY KEY (site_id, day, cell)
);

-- The rows the digest has already read, rolled up once here; it adds every row after them.
INSERT INTO site_visit_cells (site_id, day, cell, source, medium, campaign, content, term, referrer_host, click_kind, country, region, device, browser, os, visits, bounces, seconds, pages, numbers)
SELECT site_id, day, hashtextextended(source || E'\x1f' || medium || E'\x1f' || campaign || E'\x1f' || content || E'\x1f' || term || E'\x1f' || referrer_host || E'\x1f' || click_kind || E'\x1f' || country || E'\x1f' || region || E'\x1f' || device || E'\x1f' || browser || E'\x1f' || os, 0),
       source, medium, campaign, content, term, referrer_host, click_kind, country, region, device, browser, os,
       count(*), count(*) FILTER (WHERE bounced), sum(seconds), sum(pages), array_agg(DISTINCT day_number ORDER BY day_number)
FROM site_visit_rows WHERE digested
GROUP BY site_id, day, source, medium, campaign, content, term, referrer_host, click_kind, country, region, device, browser, os;

CREATE INDEX site_visit_rows_cell_idx ON site_visit_rows (site_id, (hashtextextended(source || E'\x1f' || medium || E'\x1f' || campaign || E'\x1f' || content || E'\x1f' || term || E'\x1f' || referrer_host || E'\x1f' || click_kind || E'\x1f' || country || E'\x1f' || region || E'\x1f' || device || E'\x1f' || browser || E'\x1f' || os, 0)), day);
