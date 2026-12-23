-- Round B's surveys and site capture (B4, DESIGN 16 B; lib/feedback/site-surveys.ts): a survey shown on one of the
-- company's websites (the blog's sites) by the site's one script, with its own rules, made off; a tool's turn-on and a
-- tool's change to a live one wait for a person while the hold is on, each release bound to a fingerprint of what the
-- person saw. A survey's own link (its key minted the first time it is turned on), and its pairing with a Pampas form.

CREATE TABLE site_surveys (
  id text PRIMARY KEY,
  public_key text NOT NULL CONSTRAINT site_surveys_public_key_key UNIQUE CONSTRAINT site_surveys_public_key_check CHECK (public_key ~ '^[a-z0-9]{6,20}$'),
  site_id text NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  survey_id text NOT NULL REFERENCES surveys(id),
  -- Opens, pages, address parameters, came from, devices, this visit: lib/feedback/site-rules.ts holds their shape.
  rules jsonb NOT NULL CONSTRAINT site_surveys_rules_check CHECK (jsonb_typeof(rules) = 'object'),
  share smallint NOT NULL DEFAULT 100 CONSTRAINT site_surveys_share_check CHECK (share BETWEEN 1 AND 100),
  again text NOT NULL DEFAULT 'visit' CONSTRAINT site_surveys_again_check CHECK (again IN ('visit', 'days', 'answered')),
  again_days smallint CONSTRAINT site_surveys_again_days_check CHECK (again_days IS NULL OR again_days BETWEEN 1 AND 365),
  who text NOT NULL DEFAULT 'everyone' CONSTRAINT site_surveys_who_check CHECK (who IN ('everyone', 'known', 'unknown', 'segment')),
  segment_id text REFERENCES segments(id) ON DELETE SET NULL,
  starts_at timestamptz,
  ends_at timestamptz,
  stop_after integer CONSTRAINT site_surveys_stop_after_check CHECK (stop_after IS NULL OR stop_after BETWEEN 1 AND 1000000),
  -- The site's list order, top first: the higher one in the list goes first when two match at once.
  position integer NOT NULL DEFAULT 0,
  -- On: since when, by whom, and the fingerprint the turn-on released.
  on_at timestamptz,
  on_by text REFERENCES users(id) ON DELETE SET NULL,
  on_fingerprint text,
  -- Off by itself: its count reached, or its window ended.
  stopped_reason text CONSTRAINT site_surveys_stopped_reason_check CHECK (stopped_reason IN ('count', 'ended')),
  -- A tool's ask to turn it on, waiting for a person (the hold), and the fingerprint the ask was made against.
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT site_surveys_ask_note_check CHECK (char_length(ask_note) <= 500),
  ask_fingerprint text,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT site_surveys_again_days_needed CHECK ((again = 'days') = (again_days IS NOT NULL)),
  CONSTRAINT site_surveys_window_check CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
);
-- One survey once on a site; at most 10 on per site, checked in lib/feedback/site-surveys.ts under the site's row lock.
CREATE UNIQUE INDEX site_surveys_one ON site_surveys (site_id, survey_id) WHERE archived_at IS NULL;
CREATE INDEX site_surveys_site_idx ON site_surveys (site_id, position, created_at) WHERE archived_at IS NULL;
CREATE INDEX site_surveys_survey_idx ON site_surveys (survey_id) WHERE archived_at IS NULL;
CREATE INDEX site_surveys_waiting_idx ON site_surveys (asked_at) WHERE asked_at IS NOT NULL;

-- A tool's change to a live site survey's rules, or to a live survey's public words, waiting for a person: released
-- against the fingerprint of the state it makes (after_fingerprint), stale once anything under it changed.
CREATE TABLE survey_held_changes (
  id text PRIMARY KEY,
  target text NOT NULL CONSTRAINT survey_held_changes_target_check CHECK (target IN ('site_survey', 'survey')),
  site_survey_id text REFERENCES site_surveys(id) ON DELETE CASCADE,
  survey_id text REFERENCES surveys(id) ON DELETE CASCADE,
  payload jsonb NOT NULL CONSTRAINT survey_held_changes_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  fields text[] NOT NULL,
  after_fingerprint text NOT NULL,
  state text NOT NULL DEFAULT 'waiting' CONSTRAINT survey_held_changes_state_check CHECK (state IN ('waiting', 'released', 'sent_back', 'stale')),
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  note text CONSTRAINT survey_held_changes_note_check CHECK (char_length(note) <= 500),
  decided_by text REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  reason text CONSTRAINT survey_held_changes_reason_check CHECK (char_length(reason) <= 300),
  -- Every change names its survey; a site survey's names its site survey too.
  CONSTRAINT survey_held_changes_target_ref CHECK ((target = 'site_survey') = (site_survey_id IS NOT NULL) AND survey_id IS NOT NULL)
);
CREATE UNIQUE INDEX survey_held_changes_one_site_survey ON survey_held_changes (site_survey_id) WHERE state = 'waiting' AND target = 'site_survey';
CREATE UNIQUE INDEX survey_held_changes_one_survey ON survey_held_changes (survey_id) WHERE state = 'waiting' AND target = 'survey';
CREATE INDEX survey_held_changes_waiting_idx ON survey_held_changes (asked_at) WHERE state = 'waiting';
CREATE INDEX survey_held_changes_decided_idx ON survey_held_changes (decided_at) WHERE state <> 'waiting';

-- The survey's own link (/q/<key>), off until a person turns it on: its key is minted the first time and kept, so a
-- printed code keeps working; and a Pampas survey's pairing (the form, its address, its questions, which question
-- fills which field on a person).
ALTER TABLE surveys
  ADD COLUMN link_key text CONSTRAINT surveys_link_key_key UNIQUE CONSTRAINT surveys_link_key_check CHECK (link_key ~ '^[a-z0-9]{6,20}$'),
  ADD COLUMN link_on_at timestamptz,
  ADD COLUMN link_on_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN link_asked_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN link_asked_at timestamptz,
  ADD COLUMN link_ask_note text CONSTRAINT surveys_link_ask_note_check CHECK (char_length(link_ask_note) <= 500),
  ADD COLUMN link_ask_fingerprint text,
  ADD COLUMN pampas_form jsonb,
  ADD COLUMN pampas_address text CONSTRAINT surveys_pampas_address_check CHECK (char_length(pampas_address) <= 2000),
  ADD COLUMN pampas_questions jsonb NOT NULL DEFAULT '[]' CONSTRAINT surveys_pampas_questions_check CHECK (jsonb_typeof(pampas_questions) = 'array'),
  ADD COLUMN pampas_question_fields jsonb NOT NULL DEFAULT '{}' CONSTRAINT surveys_pampas_question_fields_check CHECK (jsonb_typeof(pampas_question_fields) = 'object'),
  ADD COLUMN pampas_last_at timestamptz;
CREATE INDEX surveys_link_waiting_idx ON surveys (link_asked_at) WHERE link_asked_at IS NOT NULL;

-- What a site's script counts for a survey: shown, closed without an answer, and (a Pampas survey) Start pressed.
ALTER TABLE site_counts DROP CONSTRAINT site_counts_event_check;
ALTER TABLE site_counts ADD CONSTRAINT site_counts_event_check CHECK (event IN ('shown', 'closed', 'inline', 'signup', 'survey_shown', 'survey_closed', 'survey_started'));
