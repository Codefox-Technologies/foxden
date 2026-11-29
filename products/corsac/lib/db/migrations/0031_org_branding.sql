-- 0031_org_branding: what counterparties see (name, logo, accent, support
-- address, email footer line).
--
-- Corsac is one organisation per instance (ORG_NAME in the environment, one
-- instance_settings row), so branding is instance-wide: columns on that row,
-- not a table keyed by organisation. Every column is NULL until an admin sets
-- it, and NULL everywhere means "render exactly as before".
--
-- The logo bytes live under STORAGE_DIR like every other stored file;
-- brand_logo_key is the object key, brand_logo_type the validated media type
-- (image/png or image/jpeg only; SVG is never accepted, see lib/branding).
ALTER TABLE instance_settings
  ADD COLUMN brand_name text,
  ADD COLUMN brand_logo_key text,
  ADD COLUMN brand_logo_type text,
  ADD COLUMN brand_accent text,
  ADD COLUMN brand_support_email text,
  ADD COLUMN brand_footer text;

ALTER TABLE instance_settings
  ADD CONSTRAINT instance_settings_brand_logo_type_check
  CHECK (brand_logo_type IS NULL OR brand_logo_type IN ('image/png', 'image/jpeg'));

ALTER TABLE instance_settings
  ADD CONSTRAINT instance_settings_brand_accent_check
  CHECK (brand_accent IS NULL OR brand_accent ~ '^#[0-9a-f]{6}$');
