-- Growth, 0100: journeys (lib/journeys/), emails that go by themselves, one contact at a time, when something happens to
-- that contact: they join a topic, confirm a sign-up, come to match rules, go quiet, or reach a date's anniversary.
--
-- A journey has at most one draft version and one live version; older live versions are retired, and people may still
-- be following one. A version's definition (the trigger, the path of steps, the exit and the goal) never changes once
-- it is published. Each pass of one contact through one journey is an enrolment, keyed by what let them in
-- (`entry_key`), so a scan that reads an event twice never lets anyone in twice; each step an enrolment reaches is one
-- step run, and a structured path visits a step once, so a re-run of a step changes nothing.
--
-- A journey's email goes out through a campaign row of its own (a carrier: `campaigns.journey_id` and its step and
-- round), one per (version, step, round), so release 1's send, tracking, reports, unsubscribe pages, results and
-- erase serve journey mail unchanged. The engine inserts one recipient row each time a contact reaches the email.
--
-- An enrolment keeps no address: `contact_id` has no foreign key, so an erased contact's rows stay as a count, as
-- `campaign_recipients` do.

CREATE TABLE journeys (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT journeys_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
  description text CONSTRAINT journeys_description_check CHECK (description IS NULL OR char_length(description) <= 500),
  state text NOT NULL DEFAULT 'draft' CONSTRAINT journeys_state_check CHECK (state IN ('draft', 'live', 'paused', 'archived')),
  live_version_id text,
  draft_version_id text,
  -- The live version's topic, kept here for the checks that ask what goes out on a topic.
  topic_id text REFERENCES topics(id),
  pause_reason text CONSTRAINT journeys_pause_reason_check CHECK (pause_reason IN ('person', 'bounces', 'complaints', 'provider', 'domain', 'mail_off', 'blocked')),
  pause_detail text,
  paused_at timestamptz,
  paused_by text REFERENCES users(id) ON DELETE SET NULL,
  -- The self-pause reads the emails handed over since this (or the last 30 days, whichever is shorter).
  watch_from timestamptz,
  started_at timestamptz,
  started_by text REFERENCES users(id) ON DELETE SET NULL,
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE SET NULL,
  -- The engine's bookkeeping: where event triggers read from (less ten minutes), when the next scan is due, the last
  -- local day a date or quiet trigger scanned, when exits and goals are next checked.
  scan_from timestamptz,
  next_scan_at timestamptz,
  dates_through date,
  next_check_at timestamptz,
  -- "Who matches when it starts": still to be entered (or passed over), at most this many with the start.
  cohort_pending boolean NOT NULL DEFAULT false,
  cohort_cap integer,
  -- The UTC day the managers were last told that people wait to enter.
  held_told_on date,
  prepared_by_agent boolean NOT NULL DEFAULT false,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT journeys_paused_check CHECK ((state = 'paused') = (pause_reason IS NOT NULL))
);
CREATE INDEX journeys_list_idx ON journeys (updated_at DESC, id DESC);
CREATE INDEX journeys_scan_idx ON journeys (next_scan_at) WHERE state = 'live';
CREATE INDEX journeys_check_idx ON journeys (next_check_at) WHERE state IN ('live', 'paused');
CREATE INDEX journeys_topic_idx ON journeys (topic_id) WHERE state <> 'archived';

CREATE TABLE journey_versions (
  id text PRIMARY KEY,
  journey_id text NOT NULL REFERENCES journeys(id),
  number integer NOT NULL CONSTRAINT journey_versions_number_check CHECK (number >= 1),
  state text NOT NULL CONSTRAINT journey_versions_state_check CHECK (state IN ('draft', 'waiting', 'live', 'retired')),
  definition jsonb NOT NULL,
  -- Copied from the definition on every save.
  topic_id text REFERENCES topics(id),
  revision integer NOT NULL DEFAULT 1,
  -- An ask (a tool call while the hold is on): what it asked for, by whom, with its note.
  ask_kind text CONSTRAINT journey_versions_ask_kind_check CHECK (ask_kind IN ('start', 'publish')),
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT journey_versions_ask_note_check CHECK (ask_note IS NULL OR char_length(ask_note) <= 1000),
  ask_move boolean,
  sent_back_by text REFERENCES users(id) ON DELETE SET NULL,
  sent_back_at timestamptz,
  sent_back_reason text CONSTRAINT journey_versions_sent_back_reason_check CHECK (sent_back_reason IS NULL OR char_length(sent_back_reason) <= 500),
  -- The release.
  published_by text REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz,
  approved_by text REFERENCES users(id) ON DELETE SET NULL,
  released_by_agent boolean NOT NULL DEFAULT false,
  entrants integer,
  moved integer,
  stayed integer,
  retired_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT journey_versions_number_key UNIQUE (journey_id, number)
);
CREATE UNIQUE INDEX journey_versions_one_draft ON journey_versions (journey_id) WHERE state IN ('draft', 'waiting');
CREATE UNIQUE INDEX journey_versions_one_live ON journey_versions (journey_id) WHERE state = 'live';
CREATE INDEX journey_versions_waiting_idx ON journey_versions (asked_at) WHERE state = 'waiting';
ALTER TABLE journeys
  ADD CONSTRAINT journeys_live_version_fkey FOREIGN KEY (live_version_id) REFERENCES journey_versions(id),
  ADD CONSTRAINT journeys_draft_version_fkey FOREIGN KEY (draft_version_id) REFERENCES journey_versions(id);

-- A journey's email goes out through a campaign row of its own: one per (version whose content is used, step, round).
ALTER TABLE campaigns
  ADD COLUMN journey_id text REFERENCES journeys(id),
  ADD COLUMN journey_version_id text REFERENCES journey_versions(id),
  ADD COLUMN journey_step_id text,
  ADD COLUMN journey_round integer,
  ADD CONSTRAINT campaigns_journey_check CHECK (
    (journey_id IS NULL) = (journey_version_id IS NULL) AND (journey_id IS NULL) = (journey_step_id IS NULL)
    AND (journey_id IS NULL) = (journey_round IS NULL));
CREATE UNIQUE INDEX campaigns_journey_carrier_key ON campaigns (journey_version_id, journey_step_id, journey_round) WHERE journey_id IS NOT NULL;
CREATE INDEX campaigns_journey_idx ON campaigns (journey_id, journey_step_id) WHERE journey_id IS NOT NULL;

CREATE TABLE journey_enrolments (
  id text PRIMARY KEY,
  journey_id text NOT NULL REFERENCES journeys(id),
  -- The path they follow.
  version_id text NOT NULL REFERENCES journey_versions(id),
  contact_id text NOT NULL,
  -- Their first, second ... time through this journey.
  round integer NOT NULL CONSTRAINT journey_enrolments_round_check CHECK (round >= 1),
  -- What let them in: cev:<event>, fsu:<sign-up>, match:<contact>:<round>, quiet:<contact>:<round>, date:<contact>:<year>.
  entry_key text NOT NULL,
  -- Entered with the start's "who matches now".
  cohort boolean NOT NULL DEFAULT false,
  entered_at timestamptz NOT NULL DEFAULT now(),
  state text NOT NULL CONSTRAINT journey_enrolments_state_check CHECK (state IN ('held', 'active', 'done', 'left')),
  -- Where they are: null once ended, and while held.
  step_id text,
  step_at timestamptz,
  waiting_on text CONSTRAINT journey_enrolments_waiting_on_check CHECK (waiting_on IN ('time', 'send')),
  -- The email they wait to be handed over.
  carrier_id text REFERENCES campaigns(id),
  next_run_at timestamptz,
  ended_at timestamptz,
  exit_reason text CONSTRAINT journey_enrolments_exit_reason_check CHECK (exit_reason IN ('finished', 'not_mailable', 'erased', 'exit_rule', 'goal',
    'stopped_matching', 'removed', 'left_out', 'journey_archived', 'matched_before_start')),
  -- A skip reason's word (unsubscribed, suppressed ...), never an address.
  exit_detail text,
  goal_met_at timestamptz,
  -- Condition triggers: seen not matching after this pass ended, so another pass may begin.
  unmatched_at timestamptz,
  let_in_by text REFERENCES users(id) ON DELETE SET NULL,
  ended_by text REFERENCES users(id) ON DELETE SET NULL,
  -- The engine's failures on this enrolment, and the last one's sentence (never data).
  attempts integer NOT NULL DEFAULT 0,
  last_error text,
  CONSTRAINT journey_enrolments_entry_key UNIQUE (journey_id, entry_key),
  CONSTRAINT journey_enrolments_ended_check CHECK ((state IN ('done', 'left')) = (ended_at IS NOT NULL)),
  CONSTRAINT journey_enrolments_reason_check CHECK ((ended_at IS NULL) = (exit_reason IS NULL))
);
CREATE UNIQUE INDEX journey_enrolments_one_live ON journey_enrolments (journey_id, contact_id) WHERE ended_at IS NULL;
CREATE INDEX journey_enrolments_due_idx ON journey_enrolments (next_run_at) WHERE state = 'active';
CREATE INDEX journey_enrolments_where_idx ON journey_enrolments (journey_id, state, step_id);
CREATE INDEX journey_enrolments_contact_idx ON journey_enrolments (contact_id, journey_id, entered_at DESC);
CREATE INDEX journey_enrolments_entered_idx ON journey_enrolments (journey_id, entered_at);

CREATE TABLE journey_step_runs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrolment_id text NOT NULL REFERENCES journey_enrolments(id),
  journey_id text NOT NULL REFERENCES journeys(id),
  version_id text NOT NULL REFERENCES journey_versions(id),
  step_id text NOT NULL,
  kind text NOT NULL CONSTRAINT journey_step_runs_kind_check CHECK (kind IN ('email', 'wait', 'branch', 'end')),
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  outcome text CONSTRAINT journey_step_runs_outcome_check CHECK (outcome IN ('sent', 'skipped', 'failed', 'waited', 'yes', 'no', 'ended')),
  carrier_id text REFERENCES campaigns(id),
  detail text,
  -- A structured path visits a step once.
  CONSTRAINT journey_step_runs_once UNIQUE (enrolment_id, step_id)
);
CREATE INDEX journey_step_runs_step_idx ON journey_step_runs (journey_id, step_id, outcome);
CREATE INDEX journey_step_runs_started_idx ON journey_step_runs (journey_id, started_at);
CREATE INDEX journey_step_runs_carrier_idx ON journey_step_runs (carrier_id) WHERE carrier_id IS NOT NULL;

-- What the sign-up trigger reads (consent_events already has (topic_id, kind, at) for the topic trigger).
CREATE INDEX form_signups_confirmed_idx ON form_signups (form_id, confirmed_at) WHERE state = 'confirmed';
