-- Outreach (round B, B6, DESIGN 5.1, 6 Dec 2026), migration A: the outreach domains a company bought for cold mail
-- (never its own), the mailboxes on them (each a member's own, the person the mail comes from), each mailbox's day
-- (its cap, fixed when the row is made, taken from one send at a time), and the workspace's outreach settings.
-- `lib/outbound/` holds the rules over these tables; `lib/db/schema/outbound.ts` mirrors them.

CREATE TABLE outreach_domains (
  id text PRIMARY KEY,
  -- Lower case, no trailing dot.
  domain text NOT NULL CONSTRAINT outreach_domains_domain_check CHECK (domain = lower(domain) AND char_length(domain) BETWEEN 3 AND 253),
  -- The registrable domain (`organisationOf`), compared with the company's own.
  organisation text NOT NULL,
  status text NOT NULL DEFAULT 'unchecked' CONSTRAINT outreach_domains_status_check CHECK (status IN ('unchecked', 'passing', 'failing')),
  -- The last check, record by record (MX, SPF, DKIM, DMARC, the web address).
  checks jsonb,
  checked_at timestamptz,
  -- Checks that answered and failed in a row (a check that could not be made changes nothing).
  failed_runs integer NOT NULL DEFAULT 0,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE UNIQUE INDEX outreach_domains_live_key ON outreach_domains (domain) WHERE removed_at IS NULL;

CREATE TABLE outreach_mailboxes (
  id text PRIMARY KEY,
  domain_id text NOT NULL REFERENCES outreach_domains(id),
  -- Lower case, on its domain.
  address text NOT NULL CONSTRAINT outreach_mailboxes_address_check CHECK (address = lower(address) AND char_length(address) <= 254),
  -- The member the mail comes from: the From name, the signature, who the replies are for.
  owner_id text NOT NULL REFERENCES users(id),
  -- practice: the tests, the preview and the demo only (`lib/outbound/mail/practice.ts`).
  provider text NOT NULL CONSTRAINT outreach_mailboxes_provider_check CHECK (provider IN ('google', 'microsoft', 'smtp', 'practice')),
  -- Another mail service only: its hosts, security, user and password, sealed with the row id as associated data. Never
  -- in a tool's answer.
  secret_box text,
  signature text NOT NULL DEFAULT '' CONSTRAINT outreach_mailboxes_signature_check CHECK (char_length(signature) <= 600),
  state text NOT NULL DEFAULT 'connecting' CONSTRAINT outreach_mailboxes_state_check CHECK (state IN ('connecting', 'active', 'paused', 'disconnected', 'removed')),
  paused_reason text CONSTRAINT outreach_mailboxes_paused_reason_check CHECK (paused_reason IN ('blocked', 'bounces', 'domain', 'connection', 'person')),
  paused_at timestamptz,
  paused_by text REFERENCES users(id) ON DELETE SET NULL,
  -- The first day it sent; each self-pause puts the ramp back a week.
  ramp_started_on date,
  ramp_weeks_back integer NOT NULL DEFAULT 0 CONSTRAINT outreach_mailboxes_weeks_back_check CHECK (ramp_weeks_back >= 0),
  -- Its own ceiling, or null for the workspace's.
  ceiling integer CONSTRAINT outreach_mailboxes_ceiling_check CHECK (ceiling BETWEEN 1 AND 100),
  -- Gmail's historyId, Graph's delta link, or the folder's UIDVALIDITY and last UID: moved only after what was read commits.
  sync_cursor jsonb,
  -- The last read that finished: a send needs one within 120 seconds.
  synced_at timestamptz,
  sync_failures integer NOT NULL DEFAULT 0,
  sync_error text,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE UNIQUE INDEX outreach_mailboxes_live_key ON outreach_mailboxes (address) WHERE removed_at IS NULL;
CREATE INDEX outreach_mailboxes_owner_idx ON outreach_mailboxes (owner_id) WHERE removed_at IS NULL;

-- The token store the shared integrations read for a Google or Microsoft mailbox: sealed, never answered.
CREATE TABLE outreach_tokens (
  mailbox_id text PRIMARY KEY REFERENCES outreach_mailboxes(id),
  provider text NOT NULL CONSTRAINT outreach_tokens_provider_check CHECK (provider IN ('google', 'microsoft')),
  account_email text NOT NULL,
  scopes text[] NOT NULL,
  sealed text NOT NULL,
  expires_at timestamptz,
  revoked_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- A UTC day per mailbox. Each send takes one from it in its own transaction, and the CHECK means no mailbox ever passes
-- its cap, whatever runs at once. Replies a member sends to someone who wrote back are counted apart, outside the cap.
CREATE TABLE outreach_mailbox_days (
  mailbox_id text NOT NULL REFERENCES outreach_mailboxes(id),
  day date NOT NULL,
  cap integer NOT NULL CONSTRAINT outreach_mailbox_days_cap_check CHECK (cap BETWEEN 0 AND 100),
  sent integer NOT NULL DEFAULT 0,
  conversation integer NOT NULL DEFAULT 0,
  bounced integer NOT NULL DEFAULT 0,
  blocked integer NOT NULL DEFAULT 0,
  replied integer NOT NULL DEFAULT 0,
  PRIMARY KEY (mailbox_id, day),
  CONSTRAINT outreach_mailbox_days_sent_check CHECK (sent BETWEEN 0 AND cap)
);

-- The workspace's outreach settings (DESIGN 5.1, 12.11). The gap between two sends from one mailbox is two columns, a
-- random time between them (four to nine minutes). Reply text is kept with the contact unless a keeping period is set.
ALTER TABLE instance_settings
  ADD COLUMN outreach_ramp_start integer NOT NULL DEFAULT 10 CONSTRAINT instance_settings_outreach_ramp_start_check CHECK (outreach_ramp_start BETWEEN 1 AND 100),
  ADD COLUMN outreach_ramp_step integer NOT NULL DEFAULT 5 CONSTRAINT instance_settings_outreach_ramp_step_check CHECK (outreach_ramp_step BETWEEN 0 AND 50),
  ADD COLUMN outreach_ceiling integer NOT NULL DEFAULT 40 CONSTRAINT instance_settings_outreach_ceiling_check CHECK (outreach_ceiling BETWEEN 1 AND 100),
  ADD COLUMN outreach_gap_min_seconds integer NOT NULL DEFAULT 240,
  ADD COLUMN outreach_gap_max_seconds integer NOT NULL DEFAULT 540,
  ADD CONSTRAINT instance_settings_outreach_gap_check CHECK (outreach_gap_min_seconds BETWEEN 30 AND 3600 AND outreach_gap_max_seconds BETWEEN outreach_gap_min_seconds AND 7200),
  ADD COLUMN outreach_window jsonb NOT NULL DEFAULT '{"days":["mon","tue","wed","thu","fri"],"from":"08:00","to":"17:30"}',
  ADD COLUMN outreach_bounce_pause jsonb NOT NULL DEFAULT '{"of_last":50,"hard":3,"per_day":5}',
  ADD COLUMN outreach_reply_keep_days integer CONSTRAINT instance_settings_outreach_reply_keep_check CHECK (outreach_reply_keep_days BETWEEN 30 AND 730),
  ADD COLUMN outreach_company_reply text NOT NULL DEFAULT 'stop_others' CONSTRAINT instance_settings_outreach_company_reply_check CHECK (outreach_company_reply IN ('stop_others', 'ask', 'nothing')),
  ADD COLUMN outreach_one_at_a_time boolean NOT NULL DEFAULT true,
  -- The stop words (DESIGN 8.1.8), English first and the same few in Afrikaans, French, German, Spanish and Portuguese:
  -- `DEFAULT_STOP_WORDS` in `lib/outbound/words.ts` is the same list, and `lib/outbound/ground.int.test.ts` holds the
  -- two to each other. A tool may add words, never take one away.
  ADD COLUMN outreach_stop_words text[] NOT NULL DEFAULT ARRAY[
    'unsubscribe', 'remove me', 'take me off', 'stop emailing', 'stop contacting', 'do not contact', 'don''t contact me', 'opt out', 'leave me alone', 'no more emails',
    'uitteken', 'verwyder my', 'moenie my kontak nie', 'los my uit',
    'désabonner', 'désinscrire', 'retirez-moi', 'ne me contactez plus',
    'abmelden', 'austragen', 'entfernen sie mich', 'kontaktieren sie mich nicht',
    'darme de baja', 'dar de baja', 'no me contacte', 'no me escriba',
    'descadastrar', 'cancelar inscrição', 'remova-me', 'não me contate'
  ]::text[],
  ADD COLUMN outreach_source_words jsonb NOT NULL DEFAULT '{}',
  ADD COLUMN outreach_privacy_url text,
  ADD COLUMN outreach_ai_sort boolean NOT NULL DEFAULT true,
  ADD COLUMN outreach_deal_stages text[] NOT NULL DEFAULT '{}',
  ADD COLUMN outreach_extra_throwaway text[] NOT NULL DEFAULT '{}',
  ADD COLUMN companies_house_key_sealed text;
