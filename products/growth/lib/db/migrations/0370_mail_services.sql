-- The mail services Growth sends through (round A, delivery, DESIGN 4 and 8A, 4 Dec 2026): the suite's own (Resend or a
-- box's SMTP, set in Foxden Admin, one row made here and never removed), and named services a person adds on Settings,
-- Email: Amazon SES, Postmark, another mail server. One is the main and one may be the fallback, which takes over only
-- while the main cannot carry mail; every other service is out of use. Every install starts on the suite's row as its
-- main, so nothing changes for one that does nothing.

CREATE TABLE mail_services (
  id text PRIMARY KEY,
  kind text NOT NULL CONSTRAINT mail_services_kind_check CHECK (kind IN ('suite', 'ses', 'postmark', 'smtp')),
  name text NOT NULL CONSTRAINT mail_services_name_check CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  -- In use for Growth's mail: the main, the fallback, or null (out of use).
  use text CONSTRAINT mail_services_use_check CHECK (use IN ('main', 'fallback')),
  -- What is not secret: ses {region, configuration_set}; postmark {stream, unsubscribe}; smtp {host, port, security, user}.
  settings jsonb NOT NULL DEFAULT '{}',
  -- The key, sealed (salt growth/mail-services/v1, the row's id as associated data): ses {access_key_id,
  -- secret_access_key}; postmark {server_token}; smtp {password}. Never shown again, never in a tool's answer.
  secret_box text,
  -- How its reports reach Growth: 'own' is the service's own channel (Resend's webhook for the suite on Resend, SNS for
  -- SES, Postmark's webhooks); a mail server chooses one of the others, and is 'none' until a person does.
  reports text NOT NULL DEFAULT 'own' CONSTRAINT mail_services_reports_check CHECK (reports IN ('own', 'ses', 'postmark', 'sendgrid', 'mailbox', 'none')),
  -- The reports' trust anchors, set on the screen only: ses {topic_arn, confirmed_at}; sendgrid {public_key};
  -- postmark {user}.
  reports_settings jsonb NOT NULL DEFAULT '{}',
  -- The Postmark webhook's password Growth made, sealed (salt growth/mail-reports/v1).
  reports_box text,
  state text NOT NULL DEFAULT 'unchecked' CONSTRAINT mail_services_state_check CHECK (state IN ('unchecked', 'ready', 'resting', 'refused', 'unreadable')),
  -- The provider's own short words, or Growth's sentence: never a key.
  state_words text CONSTRAINT mail_services_state_words_check CHECK (char_length(state_words) <= 300),
  rest_cause text CONSTRAINT mail_services_rest_cause_check CHECK (rest_cause IN ('key', 'capacity', 'outage', 'setup', 'reputation')),
  resting_until timestamptz,
  failures_in_row integer NOT NULL DEFAULT 0,
  -- The most messages a second the provider allows (SES's MaxSendRate); null when it does not say.
  max_rate integer CONSTRAINT mail_services_max_rate_check CHECK (max_rate > 0),
  checked_at timestamptz,
  -- What the last check found (DESIGN 4.3): never a key.
  last_check jsonb,
  last_report_at timestamptz,
  -- A practice service (the preview, the demo, the tests): allowed only while EMAIL_FILE_DIR is set, sends nothing.
  practice boolean NOT NULL DEFAULT false,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Removed: the row stays (a message's service still names it), its boxes cleared.
  archived_at timestamptz,
  CONSTRAINT mail_services_archived_out_of_use CHECK (archived_at IS NULL OR (use IS NULL AND secret_box IS NULL AND reports_box IS NULL)),
  CONSTRAINT mail_services_suite_has_no_key CHECK (kind <> 'suite' OR (secret_box IS NULL AND practice = false)),
  -- Why it rests, or why the provider stopped it (reputation): only while it rests or is refused.
  CONSTRAINT mail_services_rest_cause CHECK ((state <> 'resting' OR rest_cause IS NOT NULL) AND (rest_cause IS NULL OR state IN ('resting', 'refused')))
);
CREATE UNIQUE INDEX mail_services_use_key ON mail_services (use) WHERE use IS NOT NULL AND archived_at IS NULL;
CREATE UNIQUE INDEX mail_services_one_suite_key ON mail_services (kind) WHERE kind = 'suite';
CREATE UNIQUE INDEX mail_services_live_name_key ON mail_services (lower(btrim(name))) WHERE archived_at IS NULL;

INSERT INTO mail_services (id, kind, name, use, state) VALUES ('msv_suite', 'suite', 'Foxden''s mail service', 'main', 'ready');

-- A test may go through one service on purpose ("Send me a test" on a service's page).
ALTER TABLE test_sends ADD COLUMN service_id text REFERENCES mail_services(id);
