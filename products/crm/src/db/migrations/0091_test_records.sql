-- Test records (Bastian's PRD of 5 October, section 5 rule 7): an admin flags a
-- company, a lead or an opportunity as a test, and every number leaves it out.
-- A test deal that was the only loss made the win rate read 0%.
--
-- A flagged company makes everything under it test, but nothing is copied down
-- onto those rows: the reports ask at read time (modules/test-records), so
-- unflagging the company puts every lead and opportunity under it back.
--
-- Additive and safe on a live database: a NOT NULL column with a constant
-- default is a catalogue change, not a table rewrite, and no existing record is
-- a test until an admin says so.
ALTER TABLE companies ADD COLUMN is_test boolean NOT NULL DEFAULT false;
ALTER TABLE leads ADD COLUMN is_test boolean NOT NULL DEFAULT false;
ALTER TABLE deals ADD COLUMN is_test boolean NOT NULL DEFAULT false;
