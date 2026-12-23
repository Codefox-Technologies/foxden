-- Reports (round C, C3), step 6 (DESIGN 8 and 11): a shared Results link (analytics' `results_shares`, 0482) carries
-- saved reports and one board beside its sections. A cross-area edit recorded in `lib/areas/migrations.ts`, as
-- analytics recorded A5's.
--
-- `report_ids`: the reports it shows. `board_id`: the board it shows, set null if the board is ever deleted (which
-- moves the link's fingerprint, so it stops opening until a person releases it again). `parts`: what a person
-- released of each report and board, `{ "<id>": { "fp": "<fingerprint of its name and definition>", "manager": bool } }`.
-- The public page draws a report or board only while its fingerprint now is the released one; a change since waits
-- for a person beside the link (`asked_change`), and the rest goes on drawing.

ALTER TABLE results_shares ADD COLUMN report_ids text[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE results_shares ADD COLUMN board_id text REFERENCES boards(id) ON DELETE SET NULL;
ALTER TABLE results_shares ADD COLUMN parts jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT results_shares_parts_check CHECK (jsonb_typeof(parts) = 'object');
ALTER TABLE results_shares ADD CONSTRAINT results_shares_report_ids_check CHECK (cardinality(report_ids) <= 10);
-- A link may now show reports or a board and none of analytics' sections; it still shows something.
ALTER TABLE results_shares DROP CONSTRAINT results_shares_sections_check;
ALTER TABLE results_shares ADD CONSTRAINT results_shares_sections_check CHECK (cardinality(sections) <= 8
  AND sections <@ ARRAY['traffic', 'pages', 'places', 'goals', 'funnels', 'paths', 'retention', 'revenue']::text[]);
ALTER TABLE results_shares ADD CONSTRAINT results_shares_shows_check
  CHECK (cardinality(sections) >= 1 OR cardinality(report_ids) >= 1 OR board_id IS NOT NULL OR state IN ('ended', 'revoked'));
CREATE INDEX results_shares_report_ids_idx ON results_shares USING gin (report_ids) WHERE state IN ('waiting', 'live');
CREATE INDEX results_shares_board_idx ON results_shares (board_id) WHERE board_id IS NOT NULL;
