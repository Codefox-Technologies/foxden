-- The business clock stops defaulting to Dubai (Anselm, 21 Oct: a fresh install
-- must not silently be Asia/Dubai). Without BUSINESS_TIMEZONE / PHONE_REGION
-- on the box, the code now falls back to UTC and no dialling region, and the
-- instance's own `business_timezone` / `phone_region` rows decide instead.
--
-- An instance that already holds data ran on the old defaults, Asia/Dubai and
-- AE, wherever its box did not say otherwise, so this writes them down as its
-- own and nothing about it moves. A fresh install has no brand yet (migrations
-- run before scripts/bootstrap.mjs), so it gets no rows and is asked on screen.
-- The box's variables, where set, still win over these rows.
--
-- Two rows in a small table. To undo on a test database: DELETE FROM
-- app_settings WHERE key IN ('business_timezone', 'phone_region').
SET LOCAL lock_timeout = '5s';

INSERT INTO app_settings (key, value)
SELECT v.key, v.value
FROM (VALUES ('business_timezone', 'Asia/Dubai'), ('phone_region', 'AE')) AS v(key, value)
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (key) DO NOTHING;
