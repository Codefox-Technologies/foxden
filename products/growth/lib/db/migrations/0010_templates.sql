-- Growth, 0010: emails people design and keep. A template is a named email document (lib/design/document.ts, the
-- block list and its settings, as JSON), kept whole and read through one schema; a campaign (the next step) copies
-- one. An image is a picture a member uploaded for an email: its bytes live in the product's object store (Library
-- when linked), re-encoded, under the random `name` the public route serves (`/api/public/images/<name>`). The
-- company's postal address is the instance's, written into every marketing email's footer. A test send can now be
-- of a template's design.
--
-- The rules over these tables are written once, in lib/design/. Additive only.

ALTER TABLE instance_settings ADD COLUMN postal_address text
  CONSTRAINT instance_settings_postal_address_check CHECK (postal_address IS NULL OR char_length(postal_address) <= 500);

CREATE TABLE templates (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT templates_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CONSTRAINT templates_description_check CHECK (char_length(description) <= 300),
  -- The email document, version and all.
  document jsonb NOT NULL,
  -- The starter it began from, when it began from one.
  starter text,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX templates_live_idx ON templates (updated_at DESC, id DESC) WHERE archived_at IS NULL;

CREATE TABLE images (
  id text PRIMARY KEY,
  -- `<32 hex>.<png|jpg|gif>`: the stored object's name and the public route's last segment. Never reused.
  name text NOT NULL CONSTRAINT images_name_key UNIQUE CONSTRAINT images_name_check CHECK (name ~ '^[0-9a-f]{32}\.(png|jpg|gif)$'),
  -- What the member's file was called, for the library's list.
  original_name text NOT NULL DEFAULT '' CONSTRAINT images_original_name_check CHECK (char_length(original_name) <= 200),
  mime text NOT NULL CONSTRAINT images_mime_check CHECK (mime IN ('image/png', 'image/jpeg', 'image/gif')),
  width integer NOT NULL CONSTRAINT images_width_check CHECK (width > 0),
  height integer NOT NULL CONSTRAINT images_height_check CHECK (height > 0),
  bytes integer NOT NULL CONSTRAINT images_bytes_check CHECK (bytes > 0),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX images_created_idx ON images (created_at DESC, id DESC);

ALTER TABLE test_sends ADD COLUMN template_id text REFERENCES templates(id) ON DELETE SET NULL;
