-- Company size bands carry their own headcounts (PLAT-16; Corwin, 25 Oct: the
-- last day of the configuration plan). An enrichment or a LinkedIn capture
-- maps a company's headcount onto the band whose "From (employees)" is the
-- highest at or below it. The cut-points were code until now (50, 250, 1000
-- and 5000 in the Lusha mapping), so a team that redefined its bands got one
-- of the shipped ones back.
--
-- min_headcount is a nullable column on picklist_options, read only on the
-- company_size list: a band without one is never picked by a headcount, so a
-- fresh install maps nothing until an admin says where each band starts.
-- Every running instance kept the code's cut-points, so they are written onto
-- the five shipped bands under "a brand exists" (Decision 10: a value that
-- keeps what any running instance already does). A row an admin made keeps
-- its label, colour and place; a headcount already set is kept.
--
-- To undo on a test database: ALTER TABLE picklist_options DROP COLUMN
-- min_headcount (the rows this added hold nothing else). Production rolls
-- back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE picklist_options ADD COLUMN min_headcount integer
  CONSTRAINT picklist_options_min_headcount_check CHECK (min_headcount BETWEEN 1 AND 10000000);

INSERT INTO picklist_options (list, value, min_headcount)
SELECT 'company_size', v.value, v.min_headcount
FROM (VALUES
  ('micro_sme', 1),
  ('sme', 50),
  ('mid_market', 250),
  ('enterprise', 1000),
  ('large_enterprise', 5000)
) AS v(value, min_headcount)
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (list, value) DO UPDATE SET min_headcount = EXCLUDED.min_headcount
  WHERE picklist_options.min_headcount IS NULL;
