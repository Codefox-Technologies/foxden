-- Reports (round C, C3), step 7 (DESIGN 9 and 11): a Results mail (analytics' `results_reports`, 0483) carries saved
-- reports as their top rows and a link to each one's CSV. A cross-area edit recorded in `lib/areas/migrations.ts`, as
-- 0722 recorded the links'.
--
-- `report_ids`: the reports it carries. `parts`: what a person released of each,
-- `{ "<id>": { "fp": "<fingerprint of its name and definition>", "manager": bool } }`. The send carries a report only
-- while its fingerprint now is the released one; a change since waits for a person beside the mail (`asked_change`).

ALTER TABLE results_reports ADD COLUMN report_ids text[] NOT NULL DEFAULT '{}'::text[]
  CONSTRAINT results_reports_report_ids_check CHECK (cardinality(report_ids) <= 10);
ALTER TABLE results_reports ADD COLUMN parts jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT results_reports_parts_check CHECK (jsonb_typeof(parts) = 'object');
-- A mail may now hold saved reports and none of analytics' sections; it still holds something.
ALTER TABLE results_reports DROP CONSTRAINT results_reports_sections_check;
ALTER TABLE results_reports ADD CONSTRAINT results_reports_sections_check CHECK (cardinality(sections) <= 7
  AND sections <@ ARRAY['traffic', 'pages', 'sources', 'countries', 'goals', 'funnels', 'revenue']::text[]);
ALTER TABLE results_reports ADD CONSTRAINT results_reports_holds_check
  CHECK (cardinality(sections) >= 1 OR cardinality(report_ids) >= 1 OR state = 'archived');
CREATE INDEX results_reports_report_ids_idx ON results_reports USING gin (report_ids) WHERE state <> 'archived';

-- A mailed report's CSV link (`/r/csv/<token>`): 32 random bytes kept as a digest and sealed (the link's id as
-- associated data), one a mail, report and period, for exactly that period's days, 14 days. It holds no row: opening it
-- answers the report again. It goes with its mail or its report.
CREATE TABLE report_links (
  id text PRIMARY KEY,
  token_digest text NOT NULL CONSTRAINT report_links_token_digest_key UNIQUE,
  token_sealed text NOT NULL,
  report_id text NOT NULL REFERENCES reports(id) ON DELETE CASCADE,
  mail_id text NOT NULL REFERENCES results_reports(id) ON DELETE CASCADE,
  period_key text NOT NULL,
  from_day date NOT NULL,
  to_day date NOT NULL,
  expires_at timestamptz NOT NULL,
  first_opened_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT report_links_once UNIQUE (mail_id, report_id, period_key),
  CONSTRAINT report_links_days_check CHECK (from_day <= to_day)
);
CREATE INDEX report_links_expires_idx ON report_links (expires_at);
CREATE INDEX report_links_report_idx ON report_links (report_id);

-- A link's downloads a day: a bare count, nothing about who.
CREATE TABLE report_link_days (
  link_id text NOT NULL REFERENCES report_links(id) ON DELETE CASCADE,
  day date NOT NULL,
  downloads integer NOT NULL DEFAULT 0,
  PRIMARY KEY (link_id, day)
);
