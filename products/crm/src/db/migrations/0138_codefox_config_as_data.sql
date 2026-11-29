-- Codefox's own configuration as data, not product defaults (Anselm, 21 Oct).
-- Values the code fell back to were Codefox's: its two billing currencies (USD
-- and AED) and the pipeline its seed made ("codefox-services"), which
-- defaultPipeline found by that slug. The product's fallbacks become neutral
-- (USD, the first pipeline), so each value is written here as a settings row on
-- an instance that already runs on it: one with data (a brand) and no row of
-- its own for the key. An instance that set a value keeps it; a fresh install
-- (no brand yet) gets the neutral defaults, and scripts/bootstrap.mjs its own
-- rows. (The private build also wrote that instance's own partner commission
-- settings here; they are not part of the public source.)
--
-- Inserts into app_settings only; ON CONFLICT DO NOTHING keeps a row written
-- since. To undo on a test database: DELETE those keys; production rolls back
-- the image instead.
SET LOCAL lock_timeout = '5s';

INSERT INTO app_settings (key, value)
SELECT v.key, v.value
FROM (VALUES
  ('currencies', 'USD,AED')
) AS v(key, value)
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (key) DO NOTHING;

INSERT INTO app_settings (key, value)
SELECT 'default_pipeline', p.slug
FROM pipelines p
WHERE p.slug = 'codefox-services' AND p.archived_at IS NULL
ON CONFLICT (key) DO NOTHING;
