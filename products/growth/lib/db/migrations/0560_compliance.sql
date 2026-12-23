-- Compliance (round B, B7 DESIGN 10 A): the workspace's one row (the presets it follows, the privacy words' copy mark),
-- each preset's application with every row it moved, left out or found as strict, and the asks a tool's loosening or
-- erase waits in. Positions only (switch ids, level words, months, scope ids), never a person: an erase's subject is
-- kept sealed on its ask and cleared when the ask is answered.
CREATE TABLE compliance_settings (
  id text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  following text[] NOT NULL DEFAULT '{}',
  words_copied jsonb,
  words_copied_at timestamptz,
  words_copied_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO compliance_settings (id) VALUES ('default');

CREATE TABLE compliance_applications (
  id text PRIMARY KEY,
  preset text NOT NULL CHECK (char_length(preset) <= 20),
  preset_version integer NOT NULL CHECK (preset_version >= 1),
  applied_by text REFERENCES users(id) ON DELETE SET NULL,
  applied_via text NOT NULL CHECK (applied_via IN ('screen', 'tool')),
  applied_at timestamptz NOT NULL DEFAULT now(),
  moves jsonb NOT NULL CHECK (jsonb_typeof(moves) = 'array'),
  fingerprint text NOT NULL,
  undone_by text REFERENCES users(id) ON DELETE SET NULL,
  undone_at timestamptz,
  CHECK ((undone_by IS NULL) OR (undone_at IS NOT NULL))
);
CREATE INDEX compliance_applications_at_idx ON compliance_applications (applied_at DESC);

CREATE TABLE compliance_asks (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('change', 'erase')),
  rows jsonb,
  application_id text REFERENCES compliance_applications(id),
  preset text CHECK (char_length(preset) <= 20),
  subject_sealed text,
  subject_key text,
  fingerprint text NOT NULL,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  note text CHECK (char_length(note) <= 300),
  state text NOT NULL DEFAULT 'waiting' CHECK (state IN ('waiting', 'released', 'sent_back')),
  answered_by text REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  sent_back_note text CHECK (char_length(sent_back_note) <= 300),
  CHECK ((state = 'waiting') = (answered_at IS NULL)),
  CHECK (state = 'waiting' OR subject_sealed IS NULL)
);
CREATE INDEX compliance_asks_waiting_idx ON compliance_asks (asked_at) WHERE state = 'waiting';
