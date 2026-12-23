-- 0070_org_country_time_zone: the country the company works in and its time zone, set once in Admin.
--
-- Products each asked for one or both, or guessed. They reach a product inside the workspace profile
-- (`GET /api/feed/workspace`), beside the postal address (0060), and a product starts from them only where nobody has
-- chosen its own. The service checks that each is a real one. Schema of record: `src/db/schema/brand.ts`.
--
-- Additive only: two nullable columns, nothing existing touched. Never edit an applied migration.

ALTER TABLE org_brand ADD COLUMN country text;
ALTER TABLE org_brand ADD COLUMN time_zone text;
ALTER TABLE org_brand ADD CONSTRAINT org_brand_country_ck CHECK (country IS NULL OR country ~ '^[A-Z]{2}$');
ALTER TABLE org_brand ADD CONSTRAINT org_brand_time_zone_ck CHECK (time_zone IS NULL OR length(time_zone) BETWEEN 1 AND 64);
