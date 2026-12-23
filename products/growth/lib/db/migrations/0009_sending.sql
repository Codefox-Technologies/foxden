-- Growth, 0009: who Growth sends as, and how much. A sending domain is the domain marketing mail comes from (a
-- subdomain such as news. of the company's, kept apart from the app's own notices); Growth checks its SPF, DKIM and
-- DMARC records and keeps the last answer (`checks`, read by lib/mail/domains.ts) and when. A sender is a From, a
-- name and a Reply-To on one of those domains; one is the default. The daily limit is the instance's, counted per UTC
-- day in mail_daily_counts, taken from atomically by every send (lib/mail/allowance.ts). A test send is one plain
-- message a member sent to their own address, with the provider's id, so its delivery report can be shown beside it.
--
-- The rules over these tables are written once, in lib/mail/. Additive only.

ALTER TABLE instance_settings
  ADD COLUMN mail_daily_limit integer NOT NULL DEFAULT 2000
  CONSTRAINT instance_settings_mail_daily_limit_check CHECK (mail_daily_limit BETWEEN 1 AND 1000000);

CREATE TABLE mail_daily_counts (
  -- A UTC day.
  day date PRIMARY KEY,
  sent integer NOT NULL DEFAULT 0 CONSTRAINT mail_daily_counts_sent_check CHECK (sent >= 0)
);

CREATE TABLE sending_domains (
  id text PRIMARY KEY,
  -- Lower case, no trailing dot.
  domain text NOT NULL,
  -- The DKIM selector a mail server of the box's own signs with (SMTP); Resend's is known.
  dkim_selector text,
  status text NOT NULL DEFAULT 'unchecked' CONSTRAINT sending_domains_status_check CHECK (status IN ('unchecked', 'passing', 'failing')),
  -- The last check, record by record (lib/mail/dns.ts `DomainCheck`).
  checks jsonb,
  checked_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- Taken off the list; its senders were archived first, and the row stays for what was sent from them.
  removed_at timestamptz
);
CREATE UNIQUE INDEX sending_domains_live_domain_key ON sending_domains (domain) WHERE removed_at IS NULL;

CREATE TABLE senders (
  id text PRIMARY KEY,
  domain_id text NOT NULL REFERENCES sending_domains(id),
  from_name text NOT NULL,
  from_email text NOT NULL,
  reply_to text,
  is_default boolean NOT NULL DEFAULT false,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX senders_live_email_key ON senders (lower(from_email)) WHERE archived_at IS NULL;
-- At most one default among the live senders, whatever two people press at once.
CREATE UNIQUE INDEX senders_one_default_key ON senders (is_default) WHERE is_default AND archived_at IS NULL;
CREATE INDEX senders_domain_idx ON senders (domain_id);

CREATE TABLE test_sends (
  id text PRIMARY KEY,
  sender_id text NOT NULL REFERENCES senders(id),
  user_id text REFERENCES users(id) ON DELETE SET NULL,
  to_email text NOT NULL,
  -- `sent`: the mail service took it; `captured`: a test mailbox did (EMAIL_FILE_DIR), and nothing left the box.
  outcome text NOT NULL CONSTRAINT test_sends_outcome_check CHECK (outcome IN ('sent', 'captured')),
  provider_message_id text,
  -- The latest delivery report the provider sent for it, and when it happened.
  report text CONSTRAINT test_sends_report_check CHECK (report IN ('delivered', 'bounced', 'complained', 'delivery_delayed', 'opened', 'clicked')),
  report_detail text,
  reported_at timestamptz,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX test_sends_sender_idx ON test_sends (sender_id, sent_at DESC);
CREATE UNIQUE INDEX test_sends_provider_message_key ON test_sends (provider_message_id) WHERE provider_message_id IS NOT NULL;
