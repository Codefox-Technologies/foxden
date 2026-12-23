-- Pages depth (round C, C2): a page's A/B test (lib/pages/tests.ts).
--
-- A test belongs to one page and has two to four variants, A to D. A is the page as it stands (its draft is the page's
-- own while the test is a draft); B, C and D start as copies of the page's draft and are edited as drafts of their own.
-- Starting a test freezes every variant into a page_versions row of the page (the freeze a publish uses: a version never
-- changes once made) and splits the page's views between them by whole-percent weights that add up to 100. A person
-- starts it, or releases a tool's ask to start it; the same for making one variant the page. Ending a test keeps the
-- page as it stood. One open test a page (draft or running).
--
-- Counting by variant is a count per UTC day, as page_visits counts the page: views and sign-ups, and nothing about any
-- visitor (D4). A sign-up notes the variant it came through (page_signups.variant_id), never anything about who saw it.

CREATE TABLE page_tests (
  id text PRIMARY KEY,
  page_id text NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  name text NOT NULL DEFAULT '' CONSTRAINT page_tests_name_check CHECK (char_length(name) <= 120),
  state text NOT NULL DEFAULT 'draft' CONSTRAINT page_tests_state_check CHECK (state IN ('draft', 'running', 'ended')),
  -- The lead's ruling on D2: the clear leader becomes the page by itself once the result is clear, a switch on each test,
  -- on by default. Every variant was released by a person when the test started, so nothing goes live unreleased.
  auto_promote boolean NOT NULL DEFAULT true,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  started_by text REFERENCES users(id) ON DELETE SET NULL,
  ended_at timestamptz,
  ended_by text REFERENCES users(id) ON DELETE SET NULL,
  -- kept: ended with the page as it stood; promoted: a person made a variant the page; auto: the clear leader was made
  -- the page by itself.
  ended_how text CONSTRAINT page_tests_ended_how_check CHECK (ended_how IN ('kept', 'promoted', 'auto')),
  winner_variant_id text,
  -- The page's live version before a variant was made the page: what Undo puts back.
  replaced_version_id text REFERENCES page_versions(id) ON DELETE SET NULL,
  undone_at timestamptz,
  undone_by text REFERENCES users(id) ON DELETE SET NULL,
  -- A tool's ask while the hold is on: to start the test, or to make one variant the page. It waits for a person.
  asked_action text CONSTRAINT page_tests_asked_action_check CHECK (asked_action IN ('start', 'promote')),
  asked_letter text CONSTRAINT page_tests_asked_letter_check CHECK (asked_letter ~ '^[A-D]$'),
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT page_tests_ask_note_check CHECK (char_length(ask_note) <= 500),
  answer text CONSTRAINT page_tests_answer_check CHECK (answer IN ('released', 'sent_back', 'closed')),
  answered_by text REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  answer_note text CONSTRAINT page_tests_answer_note_check CHECK (char_length(answer_note) <= 300),
  CONSTRAINT page_tests_ended_check CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
  CONSTRAINT page_tests_started_check CHECK (state = 'draft' OR started_at IS NOT NULL),
  CONSTRAINT page_tests_ask_check CHECK (asked_at IS NULL OR asked_action IS NOT NULL),
  CONSTRAINT page_tests_ask_letter_check CHECK ((asked_action = 'promote') = (asked_letter IS NOT NULL))
);
-- One open test a page: a draft or a running one.
CREATE UNIQUE INDEX page_tests_open_key ON page_tests (page_id) WHERE state <> 'ended';
CREATE INDEX page_tests_page_idx ON page_tests (page_id, created_at);
CREATE INDEX page_tests_waiting_idx ON page_tests (asked_at) WHERE asked_at IS NOT NULL AND answered_at IS NULL;

CREATE TABLE page_test_variants (
  id text PRIMARY KEY,
  test_id text NOT NULL REFERENCES page_tests(id) ON DELETE CASCADE,
  letter text NOT NULL CONSTRAINT page_test_variants_letter_check CHECK (letter ~ '^[A-D]$'),
  label text NOT NULL DEFAULT '' CONSTRAINT page_test_variants_label_check CHECK (char_length(label) <= 60),
  -- A variant's own draft; null for A, whose draft is the page's own.
  draft jsonb,
  -- The frozen version it serves once the test starts (or a tool asked to start it).
  version_id text REFERENCES page_versions(id) ON DELETE SET NULL,
  -- A whole percent; null is an even share.
  weight integer CONSTRAINT page_test_variants_weight_check CHECK (weight BETWEEN 0 AND 100),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT page_test_variants_letter_key UNIQUE (test_id, letter),
  CONSTRAINT page_test_variants_draft_check CHECK ((letter = 'A') = (draft IS NULL))
);

ALTER TABLE page_tests ADD CONSTRAINT page_tests_winner_fk FOREIGN KEY (winner_variant_id) REFERENCES page_test_variants(id) ON DELETE SET NULL;

-- A variant's views and sign-ups per UTC day: a count, and nothing about any visitor.
CREATE TABLE page_test_days (
  test_id text NOT NULL REFERENCES page_tests(id) ON DELETE CASCADE,
  variant_id text NOT NULL REFERENCES page_test_variants(id) ON DELETE CASCADE,
  day date NOT NULL,
  views integer NOT NULL DEFAULT 0 CONSTRAINT page_test_days_views_check CHECK (views >= 0),
  signups integer NOT NULL DEFAULT 0 CONSTRAINT page_test_days_signups_check CHECK (signups >= 0),
  PRIMARY KEY (variant_id, day)
);
CREATE INDEX page_test_days_test_idx ON page_test_days (test_id, day);

-- The variant a sign-up came through, when it came through a test's variant.
ALTER TABLE page_signups ADD COLUMN variant_id text REFERENCES page_test_variants(id) ON DELETE SET NULL;
CREATE INDEX page_signups_variant_idx ON page_signups (variant_id) WHERE variant_id IS NOT NULL;
