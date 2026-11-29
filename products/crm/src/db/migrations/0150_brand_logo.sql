-- A brand's own logo, printed at the top of its quotes (Corwin, 22 Oct; DEAL-03,
-- PLAT-10). The quote used to print Fennec's lockup and a "by Codefox" byline
-- at its foot, on every instance's documents; it now prints the seller's logo
-- where one is set and nothing of ours. Edited from the quote's seller-details
-- pencil and over MCP (update_brand logoUrl).
--
-- A nullable column with no default is a catalogue change only: no rewrite,
-- and every brand starts with none. To undo on a test database: ALTER TABLE
-- brands DROP COLUMN logo_url; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE brands ADD COLUMN logo_url text CHECK (char_length(logo_url) <= 2000);
