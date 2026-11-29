-- Tax per quote line (DEAL-13, Day 8, 26 Oct): a line can carry its own tax
-- rate, say 5% on a book beside 20% on a service. NULL, every existing line
-- and the default, means the line is taxed at its quote's rate, as all of
-- them were, so no quote's total moves. The totals tax each rate's lines
-- together, after the overall discount (modules/proposals/totals.ts).
--
-- A nullable column with no default is a catalogue-only change: no rewrite,
-- and only a brief lock on proposal_lines. To undo on a test database:
-- ALTER TABLE proposal_lines DROP COLUMN tax_pct; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE proposal_lines
  ADD COLUMN tax_pct numeric(5, 2) CHECK (tax_pct >= 0 AND tax_pct <= 100);
