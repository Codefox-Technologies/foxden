-- Analytics (B2), Results by email (DESIGN 12, 14 F, step 13): a mail of the company's results on a schedule, to people
-- who can use Growth, outside addresses and Slack or Teams channels.
--
-- A tool's mail waits for a person while the hold is on (`state` waiting). A tool's widening of a live mail waits beside
-- it, as `asked_change` (the whole shape it asks for) and recipients marked `pending`, while the mail keeps sending what
-- was released; a release is bound to the fingerprint the person read. Each recipient has its own stop link: 32 random
-- bytes kept as a digest (the lookup) and sealed (to build the address at each send); a stop clears an outside address
-- and keeps only its digest, so a tool can never add it again. `results_report_sends` holds one row a mail and period,
-- so a retry or a second worker never sends a period twice.

CREATE TABLE results_reports (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT results_reports_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  site_id text REFERENCES tracked_sites(id) ON DELETE CASCADE,
  view_id text REFERENCES saved_views(id) ON DELETE RESTRICT,
  sections text[] NOT NULL CONSTRAINT results_reports_sections_check CHECK (cardinality(sections) BETWEEN 1 AND 7
    AND sections <@ ARRAY['traffic', 'pages', 'sources', 'countries', 'goals', 'funnels', 'revenue']::text[]),
  funnel_ids text[] NOT NULL DEFAULT '{}' CONSTRAINT results_reports_funnels_check CHECK (cardinality(funnel_ids) <= 3),
  fold_small boolean NOT NULL DEFAULT false,
  frequency text NOT NULL CONSTRAINT results_reports_frequency_check CHECK (frequency IN ('weekly', 'monthly')),
  weekday smallint NOT NULL DEFAULT 1 CONSTRAINT results_reports_weekday_check CHECK (weekday BETWEEN 1 AND 7),
  hour smallint NOT NULL DEFAULT 8 CONSTRAINT results_reports_hour_check CHECK (hour BETWEEN 0 AND 23),
  time_zone text NOT NULL DEFAULT 'UTC',
  sender_id text REFERENCES senders(id) ON DELETE SET NULL,
  share_id text REFERENCES results_shares(id) ON DELETE SET NULL,
  state text NOT NULL CONSTRAINT results_reports_state_check CHECK (state IN ('waiting', 'on', 'paused', 'archived')),
  fingerprint text NOT NULL,
  released_fingerprint text,
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  released_at timestamptz,
  asked_change jsonb,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT results_reports_ask_note_check CHECK (char_length(ask_note) <= 500),
  sent_back_note text CONSTRAINT results_reports_sent_back_note_check CHECK (char_length(sent_back_note) <= 500),
  next_at timestamptz,
  last_sent_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT results_reports_funnels_pair CHECK (cardinality(funnel_ids) = 0 OR 'funnels' = ANY(sections)),
  CONSTRAINT results_reports_archived_pair CHECK ((state = 'archived') = (archived_at IS NOT NULL))
);
CREATE INDEX results_reports_due_idx ON results_reports (next_at) WHERE state = 'on';

CREATE TABLE results_report_recipients (
  id text PRIMARY KEY,
  report_id text NOT NULL REFERENCES results_reports(id) ON DELETE CASCADE,
  kind text NOT NULL CONSTRAINT results_report_recipients_kind_check CHECK (kind IN ('member', 'address', 'destination')),
  user_id text REFERENCES users(id) ON DELETE CASCADE,
  address text CONSTRAINT results_report_recipients_address_check CHECK (address = lower(address)),
  address_digest text,
  destination_id text REFERENCES destinations(id) ON DELETE CASCADE,
  stop_digest text CONSTRAINT results_report_recipients_stop_digest_key UNIQUE,
  stop_sealed text,
  pending boolean NOT NULL DEFAULT false,
  added_by text REFERENCES users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz,
  removed_how text CONSTRAINT results_report_recipients_removed_how_check CHECK (removed_how IN ('unsubscribe', 'person', 'manager', 'left')),
  CONSTRAINT results_report_recipients_kind_pair CHECK (
    (kind = 'member' AND user_id IS NOT NULL AND address IS NULL AND destination_id IS NULL)
    OR (kind = 'address' AND user_id IS NULL AND address_digest IS NOT NULL AND destination_id IS NULL)
    OR (kind = 'destination' AND user_id IS NULL AND address IS NULL AND destination_id IS NOT NULL)),
  CONSTRAINT results_report_recipients_stop_pair CHECK ((kind = 'destination') = (stop_digest IS NULL)),
  CONSTRAINT results_report_recipients_removed_pair CHECK ((removed_at IS NULL) = (removed_how IS NULL))
);
CREATE UNIQUE INDEX results_report_recipients_member_key ON results_report_recipients (report_id, user_id) WHERE kind = 'member';
CREATE UNIQUE INDEX results_report_recipients_address_key ON results_report_recipients (report_id, address_digest) WHERE kind = 'address';
CREATE UNIQUE INDEX results_report_recipients_destination_key ON results_report_recipients (report_id, destination_id) WHERE kind = 'destination';

CREATE TABLE results_report_sends (
  report_id text NOT NULL REFERENCES results_reports(id) ON DELETE CASCADE,
  period_key text NOT NULL,
  state text NOT NULL CONSTRAINT results_report_sends_state_check CHECK (state IN ('sending', 'sent', 'not_sent')),
  reason text,
  recipients integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  posts integer NOT NULL DEFAULT 0,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (report_id, period_key)
);
