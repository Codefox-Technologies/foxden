CREATE TABLE theme_presets (
  id text PRIMARY KEY,
  name text NOT NULL,
  theme jsonb NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX theme_presets_name_uq ON theme_presets (name);

CREATE TABLE instance_fonts (
  id text PRIMARY KEY,
  family text NOT NULL,
  weights int[] NOT NULL,
  files jsonb NOT NULL,                -- [{ weight, file }] under STORAGE_DIR/fonts/<id>/
  license text NOT NULL DEFAULT 'OFL',
  downloaded_by text REFERENCES users(id) ON DELETE SET NULL,
  downloaded_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX instance_fonts_family_uq ON instance_fonts (family);
