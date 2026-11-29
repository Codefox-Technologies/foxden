-- One more code fallback that was Codefox's own becomes its data (Corwin, 22 Oct,
-- Decision 7). The lead-source dropdown offered Codefox's vendor stack (Lusha,
-- Sales Navigator, FullEnrich); the product's fallback is now the neutral list a
-- fresh install's bootstrap saves. (The private build also wrote that
-- instance's own expected commission rate here; it is not part of the public
-- source. The product's default is no rate: the expected commission card is
-- left out until somebody sets one.)
--
-- It is written for an instance that already has data (a brand) and no row of
-- its own, so every running instance reads what it read before: it preserves
-- today's behaviour, which is the "a brand exists" guard (Decision 10). A fresh
-- install has no brand while migrations run, and scripts/bootstrap.mjs writes
-- its own rows after them.
--
-- An instance nobody saved lead sources on did not hold anybody to the list.
-- Writing one here would start refusing imports and agents a source off it, so
-- the row this writes carries the mark lead_sources_unsaved
-- (modules/settings/registry.ts): offered, not enforced, until an admin saves
-- the list, which removes the mark.
--
-- Inserts into app_settings only; ON CONFLICT DO NOTHING keeps a row written
-- since. To undo on a test database: DELETE the keys lead_sources and
-- lead_sources_unsaved where updated_by IS NULL; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

WITH written AS (
  INSERT INTO app_settings (key, value)
  SELECT 'lead_sources', 'lusha,linkedin,sales_navigator,fullenrich,referral,website'
  WHERE EXISTS (SELECT 1 FROM brands)
  ON CONFLICT (key) DO NOTHING
  RETURNING key
)
INSERT INTO app_settings (key, value)
SELECT 'lead_sources_unsaved', 'true' FROM written
ON CONFLICT (key) DO NOTHING;
