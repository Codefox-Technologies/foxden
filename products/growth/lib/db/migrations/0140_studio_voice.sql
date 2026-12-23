-- The studio's brand voice and its settings (lib/studio/).
--
-- The brand voice is the company's way of writing: a tone, words it uses and avoids, a sign-off and a few examples.
-- Every save is a new version, never an update, so a draft can say which version it followed and Undo saves the
-- previous version's values again as a newer one. The current voice is the highest version; no row is no voice.
-- The runtime login may only add versions (scripts/runtime-role.mjs revokes UPDATE and DELETE).
CREATE TABLE brand_voice_versions (
  version integer PRIMARY KEY,
  tone text NOT NULL DEFAULT '' CONSTRAINT brand_voice_versions_tone_check CHECK (char_length(tone) <= 1000),
  -- Up to 40 each, each up to 40 characters (checked in lib/studio/voice.ts).
  use_words text[] NOT NULL DEFAULT '{}',
  avoid_words text[] NOT NULL DEFAULT '{}',
  sign_off text NOT NULL DEFAULT '' CONSTRAINT brand_voice_versions_sign_off_check CHECK (char_length(sign_off) <= 120),
  -- [{ label, text }], at most five.
  examples jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by text NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- What the studio may read, for the whole workspace: one row. Kept apart from instance_settings so the studio's
-- columns live in its own range. A missing row reads as the defaults (every source on); a save writes it.
CREATE TABLE studio_settings (
  id text PRIMARY KEY DEFAULT 'default' CONSTRAINT studio_settings_one_row CHECK (id = 'default'),
  read_calls boolean NOT NULL DEFAULT true,
  read_meetings boolean NOT NULL DEFAULT true,
  read_pages boolean NOT NULL DEFAULT true,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO studio_settings (id) VALUES ('default');
