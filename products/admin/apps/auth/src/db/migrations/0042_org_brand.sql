-- 0042_org_brand: the company's brand, set once in Admin.
--
-- Decision 3 of the settings ruling (docs/2026-11-10-settings-levels.md): one company brand (logo, accent, paper
-- size, support address), worn by every connected product's documents and emails wherever the product has no
-- brand of its own for that page. It reaches a product inside the workspace profile (`GET /api/feed/workspace`);
-- the logo itself is served publicly at `/api/brand/logo`, because an email client has to be able to fetch it.
--
-- Schema of record: `src/db/schema/brand.ts`. The short version:
--
--  - One row per organization, made on first save. No row means no brand, and every product keeps its own look.
--  - The logo's bytes are in the row (bytea), at most 256 KB, PNG, JPEG or WebP only (the service checks the
--    file's own first bytes, not the name it arrived with; the constraint below checks the type it recorded).
--    It is not a file anybody uploads to keep: it is one small image that Admin must be able to serve with no
--    other product installed, so it does not go through Library's file store.
--  - Every check the service makes is a constraint here too, so a row no service wrote cannot hold a colour that
--    is not a colour: the accent is interpolated into CSS and inline email styles downstream.
--
-- Additive only: one new table, nothing existing touched. Never edit an applied migration; add a new file instead.

CREATE TABLE org_brand (
  org_id        text PRIMARY KEY REFERENCES orgs(id) ON DELETE CASCADE,
  accent        text,
  paper         text,
  support_email text,
  logo          bytea,
  logo_type     text,
  logo_sha256   text,
  updated_at    timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT org_brand_accent_ck CHECK (accent IS NULL OR accent ~ '^#[0-9a-f]{6}$'),
  CONSTRAINT org_brand_paper_ck CHECK (paper IS NULL OR paper IN ('A4', 'Letter')),
  CONSTRAINT org_brand_support_email_ck CHECK (support_email IS NULL OR (length(support_email) <= 254 AND support_email ~ '^[^[:space:]@]+@[^[:space:]@.]+(\.[^[:space:]@.]+)+$')),
  CONSTRAINT org_brand_logo_whole_ck CHECK ((logo IS NULL) = (logo_type IS NULL) AND (logo IS NULL) = (logo_sha256 IS NULL)),
  CONSTRAINT org_brand_logo_type_ck CHECK (logo_type IS NULL OR logo_type IN ('image/png', 'image/jpeg', 'image/webp')),
  CONSTRAINT org_brand_logo_size_ck CHECK (logo IS NULL OR octet_length(logo) BETWEEN 1 AND 262144),
  CONSTRAINT org_brand_logo_sha_ck CHECK (logo_sha256 IS NULL OR logo_sha256 ~ '^[0-9a-f]{64}$')
);
