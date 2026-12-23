-- What came back (round A, delivery, DESIGN 6.5 and 8C, 4 Dec 2026): every hard bounce, soft bounce, complaint,
-- unsubscribe and refusal of the sender a provider or the bounce mailbox reported, whatever service carried the message,
-- with what it matched and what Growth did; kept 90 days (the delivery area's housekeeping), erased with its contact.
-- The bounce mailbox's own table comes with 0373, and with it this table's foreign key to it.

CREATE TABLE bounce_reports (
  id text PRIMARY KEY,
  source text NOT NULL CONSTRAINT bounce_reports_source_check CHECK (source IN ('resend', 'ses', 'postmark', 'sendgrid', 'mailbox')),
  service_id text REFERENCES mail_services(id),
  mailbox_id text,
  -- The provider's delivery id (svix-id, the SNS MessageId, Postmark's trace id, sg_event_id), or the mailbox's
  -- mailbox:<uidvalidity>:<uid>:<n>: the same report twice is kept once.
  delivery_key text NOT NULL CONSTRAINT bounce_reports_delivery_key UNIQUE CONSTRAINT bounce_reports_delivery_key_check CHECK (char_length(delivery_key) <= 300),
  kind text NOT NULL CONSTRAINT bounce_reports_kind_check CHECK (kind IN ('hard', 'soft', 'complaint', 'unsubscribed', 'other')),
  address text CONSTRAINT bounce_reports_address_check CHECK (char_length(address) <= 320),
  code text CONSTRAINT bounce_reports_code_check CHECK (char_length(code) <= 80),
  detail text CONSTRAINT bounce_reports_detail_check CHECK (char_length(detail) <= 300),
  matched text NOT NULL CONSTRAINT bounce_reports_matched_check CHECK (matched IN ('campaign', 'test', 'confirmation', 'address_only', 'none')),
  campaign_id text,
  contact_id text,
  action text NOT NULL CONSTRAINT bounce_reports_action_check CHECK (action IN ('do_not_mail', 'counted', 'none')),
  reported_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bounce_reports_list_idx ON bounce_reports (received_at DESC, id DESC);
CREATE INDEX bounce_reports_address_idx ON bounce_reports (address) WHERE address IS NOT NULL;

-- Soft bounces in a row, per address: a delivery resets it (written only when it is above nought); N in a row put the
-- address on the do-not-mail list.
CREATE TABLE address_health (
  normalized_email text PRIMARY KEY,
  soft_in_row integer NOT NULL DEFAULT 0,
  last_soft_at timestamptz,
  last_delivered_at timestamptz
);

-- N, on Settings, Sending beside the self-pause shares: 3 by default (Keila's rule), 0 never, at most 20.
ALTER TABLE instance_settings ADD COLUMN soft_bounces_in_row integer NOT NULL DEFAULT 3
  CONSTRAINT instance_settings_soft_bounces_check CHECK (soft_bounces_in_row BETWEEN 0 AND 20);
