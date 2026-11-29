-- Quote numbers run per opportunity or across the whole instance, as the team
-- sets (DEAL-04; the re-scan of 26 Oct, row B7): the setting quote_numbering,
-- changed by the pencil beside a quote's number or set_setting. Until now
-- createQuote (modules/proposals/quotes.ts) numbered every opportunity's
-- quotes from 1, which a team sending many quotes cannot quote back by number.
--
-- A fresh install numbers across the instance. Codefox keeps per opportunity,
-- written here where this is Codefox's instance: a brand exists and the
-- codefox-services pipeline exists (Decision 10). Its quotes print exactly as
-- before: no prefix.
--
-- To undo on a test database: DELETE FROM app_settings WHERE key =
-- 'quote_numbering' AND updated_by IS NULL; production rolls back the image.
SET LOCAL lock_timeout = '5s';

INSERT INTO app_settings (key, value)
SELECT 'quote_numbering', 'per_opportunity'
WHERE EXISTS (SELECT 1 FROM brands)
  AND EXISTS (SELECT 1 FROM pipelines WHERE slug = 'codefox-services')
ON CONFLICT (key) DO NOTHING;

-- The prefix is stamped on each quote when it is made (the polish pass of 26
-- Oct): a team changing it numbers new quotes with it, and a quote already sent
-- prints as it was. Every existing quote had none.
ALTER TABLE proposals ADD COLUMN IF NOT EXISTS quote_prefix text NOT NULL DEFAULT '';
