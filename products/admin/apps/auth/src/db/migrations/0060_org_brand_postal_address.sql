-- 0060_org_brand_postal_address: the company's postal address, set once in Admin.
--
-- It sits beside the support address (0042) because it is the same kind of fact: where the company can be reached,
-- printed by connected products on what they send. It reaches them inside the workspace profile
-- (`GET /api/feed/workspace`). At most 500 characters; the service keeps it to six lines. Schema of record:
-- `src/db/schema/brand.ts`.
--
-- Additive only: one nullable column, nothing existing touched. Never edit an applied migration.

ALTER TABLE org_brand ADD COLUMN postal_address text;
ALTER TABLE org_brand ADD CONSTRAINT org_brand_postal_address_ck
  CHECK (postal_address IS NULL OR (length(postal_address) <= 500 AND length(btrim(postal_address)) > 0));
