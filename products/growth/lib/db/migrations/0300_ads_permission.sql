-- The ads permission (lib/paid/permission.ts): a person's yes or no to their email address being used for ads, kept as
-- an append-only record like the email consent record, and the current answer per contact beside it.
--
-- `recordAdsPermission` is the only writer of both tables: it appends an event and moves the answer in the same
-- transaction. No row in `ad_permissions` means the person was never asked. A tool may record a no and never a yes
-- (the checks below hold it as well as the code); a member's yes keeps how the person agreed; a sign-up's privacy
-- signal (`gpc`) is only ever a no. An erase deletes the contact, and both tables' rows go with it.

CREATE TABLE ad_permission_events (
  id text PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  answer text NOT NULL CONSTRAINT ad_permission_events_answer_check CHECK (answer IN ('yes', 'no')),
  source text NOT NULL CONSTRAINT ad_permission_events_source_check CHECK (source IN ('form', 'preferences', 'member', 'fennec', 'tool', 'gpc')),
  -- form_id, signup_id, words (the question as shown) or words_version, page, lead_id, note. Never an IP address.
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The platforms the words named when the yes was given ('google_ads', 'meta_ads', 'linkedin_ads', 'microsoft_ads').
  named text[] NOT NULL DEFAULT '{}',
  actor_id text REFERENCES users(id) ON DELETE SET NULL,
  by_tool boolean NOT NULL DEFAULT false,
  at timestamptz NOT NULL DEFAULT now(),
  -- A tool can say no, never yes; and only a tool's call is recorded as the tool's.
  CONSTRAINT ad_permission_events_tool_no CHECK (NOT by_tool OR answer = 'no'),
  CONSTRAINT ad_permission_events_tool_source CHECK ((source = 'tool') = by_tool),
  -- A privacy signal is only ever a no.
  CONSTRAINT ad_permission_events_gpc_no CHECK (source <> 'gpc' OR answer = 'no'),
  -- A member's yes says how the person agreed.
  CONSTRAINT ad_permission_events_member_note CHECK (source <> 'member' OR answer = 'no' OR length(btrim(coalesce(evidence->>'note', ''))) > 0)
);
CREATE INDEX ad_permission_events_contact_idx ON ad_permission_events (contact_id, seq DESC);

-- The current answer per contact, written with its event in one transaction. No row: not asked.
CREATE TABLE ad_permissions (
  contact_id text PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  answer text NOT NULL CONSTRAINT ad_permissions_answer_check CHECK (answer IN ('yes', 'no')),
  named text[] NOT NULL DEFAULT '{}',
  event_id text NOT NULL,
  since timestamptz NOT NULL
);
CREATE INDEX ad_permissions_answer_idx ON ad_permissions (answer, contact_id);

-- The workspace's settings for the area: one row.
CREATE TABLE ad_settings (
  id text PRIMARY KEY DEFAULT 'default' CONSTRAINT ad_settings_one_row CHECK (id = 'default'),
  audience_rule text NOT NULL DEFAULT 'said_yes' CONSTRAINT ad_settings_audience_rule_check CHECK (audience_rule IN ('said_yes', 'customers_unless_no', 'unless_no')),
  conversion_rule text NOT NULL DEFAULT 'said_yes' CONSTRAINT ad_settings_conversion_rule_check CHECK (conversion_rule IN ('said_yes', 'customers_unless_no', 'unless_no')),
  -- "How this is lawful for us": required to widen a rule, kept with the change.
  rule_reason text,
  rule_set_by text REFERENCES users(id) ON DELETE SET NULL,
  rule_set_at timestamptz,
  -- Null: the default words in the company's name.
  question text,
  question_version integer NOT NULL DEFAULT 1,
  sync_at text NOT NULL DEFAULT '05:00' CONSTRAINT ad_settings_sync_at_check CHECK (sync_at ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  sync_zone text NOT NULL DEFAULT 'UTC',
  -- The confirmations read so far (conversions, a later step).
  signup_cursor bigint NOT NULL DEFAULT 0,
  -- The Fennec conversions door's cursor (a later step).
  fennec_cursor text,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO ad_settings (id) VALUES ('default');

-- The question's words by version, so a yes that carries only a version (Fennec's) can be shown in full.
CREATE TABLE ad_question_versions (
  version integer PRIMARY KEY,
  words text NOT NULL,
  named text[] NOT NULL,
  made_at timestamptz NOT NULL DEFAULT now()
);

-- A form owns whether it asks about ads (the tick, never ticked for anyone).
ALTER TABLE forms ADD COLUMN asks_ads boolean NOT NULL DEFAULT false;
