-- Analytics: a funnel page's per-day rollups (the lead's speed ruling, 6 Dec 2026).
--
-- funnel_days: each funnel's entries by the day they entered and what they had then (the source tuple, device and
-- country, hashed as `part`): how many entered and how many reached each step. Kept by two statement triggers on
-- funnel_entries, so every way an entry comes or goes (a build, the digest, a cascade, the housekeeping) moves it once;
-- a deletion only lowers rows that exist (a funnel deleted takes its days with it first). A funnel page's counts,
-- weeks and breakdowns read it; its median times read the entries.
--
-- funnel_entries.visitor_day: a one-visit entry's visitor of the day (its row's site, day and day number, as a number),
-- so a page counts its visitors apart without reading the rows.
--
-- site_visit_days: each site's day of visit rows the digest has read, the visits of visitors told apart and their day
-- numbers, so a funnel's coverage (the visits and visitors it could read) is a sum, not a count over the year's rows.
CREATE TABLE funnel_days (
  funnel_id text NOT NULL REFERENCES funnels(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  day date NOT NULL,
  part bigint NOT NULL,
  source text NOT NULL,
  medium text NOT NULL,
  campaign text NOT NULL,
  referrer_host text NOT NULL,
  click_kind text NOT NULL,
  device text NOT NULL,
  country text NOT NULL,
  entered integer NOT NULL,
  reached integer[] NOT NULL CONSTRAINT funnel_days_reached_check CHECK (cardinality(reached) = 8),
  PRIMARY KEY (funnel_id, fingerprint, day, part)
);

CREATE FUNCTION funnel_days_added() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO funnel_days AS f (funnel_id, fingerprint, day, part, source, medium, campaign, referrer_host, click_kind, device, country, entered, reached)
  SELECT n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date,
         hashtextextended(n.source || E'\x1f' || n.medium || E'\x1f' || n.campaign || E'\x1f' || n.referrer_host || E'\x1f' || n.click_kind || E'\x1f' || n.device || E'\x1f' || n.country, 0),
         n.source, n.medium, n.campaign, n.referrer_host, n.click_kind, n.device, n.country, count(*),
         ARRAY[count(*) FILTER (WHERE n.reached >= 1), count(*) FILTER (WHERE n.reached >= 2), count(*) FILTER (WHERE n.reached >= 3), count(*) FILTER (WHERE n.reached >= 4),
               count(*) FILTER (WHERE n.reached >= 5), count(*) FILTER (WHERE n.reached >= 6), count(*) FILTER (WHERE n.reached >= 7), count(*) FILTER (WHERE n.reached >= 8)]::integer[]
  FROM new_entries n
  GROUP BY n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date, n.source, n.medium, n.campaign, n.referrer_host, n.click_kind, n.device, n.country
  ON CONFLICT (funnel_id, fingerprint, day, part) DO UPDATE SET entered = f.entered + EXCLUDED.entered,
    reached = ARRAY(SELECT a + b FROM unnest(f.reached, EXCLUDED.reached) WITH ORDINALITY AS u(a, b, i) ORDER BY i);
  RETURN NULL;
END $$;

CREATE FUNCTION funnel_days_removed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE funnel_days AS f SET entered = f.entered - o.entered, reached = ARRAY(SELECT a - b FROM unnest(f.reached, o.reached) WITH ORDINALITY AS u(a, b, i) ORDER BY i)
  FROM (
    SELECT n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date AS day,
           hashtextextended(n.source || E'\x1f' || n.medium || E'\x1f' || n.campaign || E'\x1f' || n.referrer_host || E'\x1f' || n.click_kind || E'\x1f' || n.device || E'\x1f' || n.country, 0) AS part,
           count(*)::integer AS entered,
           ARRAY[count(*) FILTER (WHERE n.reached >= 1), count(*) FILTER (WHERE n.reached >= 2), count(*) FILTER (WHERE n.reached >= 3), count(*) FILTER (WHERE n.reached >= 4),
                 count(*) FILTER (WHERE n.reached >= 5), count(*) FILTER (WHERE n.reached >= 6), count(*) FILTER (WHERE n.reached >= 7), count(*) FILTER (WHERE n.reached >= 8)]::integer[] AS reached
    FROM old_entries n
    GROUP BY 1, 2, 3, 4
  ) o
  WHERE f.funnel_id = o.funnel_id AND f.fingerprint = o.fingerprint AND f.day = o.day AND f.part = o.part;
  RETURN NULL;
END $$;

CREATE TRIGGER funnel_entries_days_added AFTER INSERT ON funnel_entries REFERENCING NEW TABLE AS new_entries FOR EACH STATEMENT EXECUTE FUNCTION funnel_days_added();
CREATE TRIGGER funnel_entries_days_removed AFTER DELETE ON funnel_entries REFERENCING OLD TABLE AS old_entries FOR EACH STATEMENT EXECUTE FUNCTION funnel_days_removed();

-- The entries already there, rolled up once.
INSERT INTO funnel_days (funnel_id, fingerprint, day, part, source, medium, campaign, referrer_host, click_kind, device, country, entered, reached)
SELECT n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date,
       hashtextextended(n.source || E'\x1f' || n.medium || E'\x1f' || n.campaign || E'\x1f' || n.referrer_host || E'\x1f' || n.click_kind || E'\x1f' || n.device || E'\x1f' || n.country, 0),
       n.source, n.medium, n.campaign, n.referrer_host, n.click_kind, n.device, n.country, count(*),
       ARRAY[count(*) FILTER (WHERE n.reached >= 1), count(*) FILTER (WHERE n.reached >= 2), count(*) FILTER (WHERE n.reached >= 3), count(*) FILTER (WHERE n.reached >= 4),
             count(*) FILTER (WHERE n.reached >= 5), count(*) FILTER (WHERE n.reached >= 6), count(*) FILTER (WHERE n.reached >= 7), count(*) FILTER (WHERE n.reached >= 8)]::integer[]
FROM funnel_entries n
GROUP BY n.funnel_id, n.fingerprint, (n.entered_at AT TIME ZONE 'UTC')::date, n.source, n.medium, n.campaign, n.referrer_host, n.click_kind, n.device, n.country;

ALTER TABLE funnel_entries ADD COLUMN visitor_day bigint;
UPDATE funnel_entries e SET visitor_day = hashtextextended(r.site_id || ':' || r.day || ':' || r.day_number, 0) FROM site_visit_rows r WHERE r.id = e.visit_row_id;

-- A page's median times and visitors read every entry of the period: the period's index holds what they read, so one
-- funnel's entries are read from it alone (an index-only scan), never the table of every funnel's.
DROP INDEX funnel_entries_period_idx;
CREATE INDEX funnel_entries_period_idx ON funnel_entries (funnel_id, fingerprint, entered_at) INCLUDE (reached, step_at, visitor_day, visitor_id, contact_id);

CREATE TABLE site_visit_days (
  site_id text NOT NULL REFERENCES tracked_sites(id) ON DELETE CASCADE,
  day date NOT NULL,
  visits integer NOT NULL CONSTRAINT site_visit_days_visits_check CHECK (visits >= 0),
  numbers integer[] NOT NULL,
  PRIMARY KEY (site_id, day)
);
INSERT INTO site_visit_days (site_id, day, visits, numbers)
SELECT site_id, day, count(*), array_agg(DISTINCT day_number ORDER BY day_number) FROM site_visit_rows WHERE digested AND day_number > 0 GROUP BY site_id, day;
