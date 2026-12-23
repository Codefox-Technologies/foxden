-- Will my mail arrive? (delivery, upgrade plan item 8, 15 Dec 2026). Three parts:
--
-- 1. DMARC aggregate reports (RFC 7489), read from the bounce mailbox Swift already opens. A report is kept once by
--    who sent it and its id, so one sent twice (or read twice) counts once; only reports about a domain Swift sends
--    from are kept. Its rows are the report's records: a sending address, how many messages, and whether they passed.
-- 2. A slow start for a campaign domain: its daily limit starts at 200 and doubles each healthy week up to the
--    workspace's limit (`lib/mail/ramp.ts`). `ramp_started_on` is the first day it sent with the slow start on;
--    `ramp_off` is a manager's switch. Every domain that has already sent starts with it off, so the upgrade slows
--    nobody.
-- 3. Each domain's count for the day (`sending_domain_days`, as outreach's mailbox days), and on each recipient the
--    domain its message was counted against, so a message given back is given back to the same domain.

CREATE TABLE dmarc_reports (
  id text PRIMARY KEY,
  mailbox_id text REFERENCES bounce_mailboxes(id) ON DELETE SET NULL,
  -- Who sent it (report_metadata): the organisation's name and its address, as the report gives them.
  org_name text NOT NULL CONSTRAINT dmarc_reports_org_name_check CHECK (char_length(org_name) BETWEEN 1 AND 255),
  org_email text CONSTRAINT dmarc_reports_org_email_check CHECK (char_length(org_email) <= 320),
  report_id text NOT NULL CONSTRAINT dmarc_reports_report_id_check CHECK (char_length(report_id) BETWEEN 1 AND 255),
  -- The domain it is about (policy_published), lower case, and the sending domain that is.
  domain text NOT NULL CONSTRAINT dmarc_reports_domain_check CHECK (char_length(domain) <= 253),
  domain_id text REFERENCES sending_domains(id) ON DELETE SET NULL,
  policy text CONSTRAINT dmarc_reports_policy_check CHECK (policy IN ('none', 'quarantine', 'reject')),
  begins_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  -- Totals over its rows: every message, those that passed DMARC, and those that did not.
  messages integer NOT NULL CONSTRAINT dmarc_reports_messages_check CHECK (messages >= 0),
  passed integer NOT NULL CONSTRAINT dmarc_reports_passed_check CHECK (passed >= 0),
  failed integer NOT NULL CONSTRAINT dmarc_reports_failed_check CHECK (failed >= 0),
  received_at timestamptz NOT NULL DEFAULT now()
);
-- One report per sender and id: a second copy changes nothing.
CREATE UNIQUE INDEX dmarc_reports_org_report_key ON dmarc_reports (lower(org_name), report_id);
CREATE INDEX dmarc_reports_domain_idx ON dmarc_reports (domain_id, ends_at);

CREATE TABLE dmarc_rows (
  report_id text NOT NULL REFERENCES dmarc_reports(id) ON DELETE CASCADE,
  n integer NOT NULL,
  -- The address mail came from, as the report gives it (an IPv4 or IPv6 address in text).
  source_ip text NOT NULL CONSTRAINT dmarc_rows_source_ip_check CHECK (char_length(source_ip) <= 64),
  messages integer NOT NULL CONSTRAINT dmarc_rows_messages_check CHECK (messages >= 0),
  disposition text CONSTRAINT dmarc_rows_disposition_check CHECK (disposition IN ('none', 'quarantine', 'reject')),
  -- The policy's own verdicts (policy_evaluated), and whether that is a pass: aligned DKIM or aligned SPF.
  dkim text CONSTRAINT dmarc_rows_dkim_check CHECK (dkim IN ('pass', 'fail')),
  spf text CONSTRAINT dmarc_rows_spf_check CHECK (spf IN ('pass', 'fail')),
  passed boolean NOT NULL,
  header_from text CONSTRAINT dmarc_rows_header_from_check CHECK (char_length(header_from) <= 253),
  dkim_domain text CONSTRAINT dmarc_rows_dkim_domain_check CHECK (char_length(dkim_domain) <= 253),
  spf_domain text CONSTRAINT dmarc_rows_spf_domain_check CHECK (char_length(spf_domain) <= 253),
  PRIMARY KEY (report_id, n)
);

ALTER TABLE sending_domains ADD COLUMN ramp_started_on date;
ALTER TABLE sending_domains ADD COLUMN ramp_off boolean NOT NULL DEFAULT false;

-- A domain that has already sent (a campaign's message handed over from it, or a test send from one of its senders)
-- starts with the slow start off.
UPDATE sending_domains d SET ramp_off = true
WHERE EXISTS (
    SELECT 1 FROM campaigns c
    WHERE c.frozen IS NOT NULL
      AND (c.frozen -> 'sender' ->> 'domainId' = d.id
        OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.frozen -> 'versions') = 'array' THEN c.frozen -> 'versions' ELSE '[]'::jsonb END) v
                   WHERE v -> 'sender' ->> 'domainId' = d.id))
      AND EXISTS (SELECT 1 FROM campaign_recipients r
                  WHERE r.campaign_id = c.id AND (r.allowance_taken OR r.state IN ('sent', 'delivered', 'bounced', 'complained')))
  )
  OR EXISTS (SELECT 1 FROM test_sends t JOIN senders s ON s.id = t.sender_id WHERE s.domain_id = d.id);

CREATE TABLE sending_domain_days (
  domain_id text NOT NULL REFERENCES sending_domains(id) ON DELETE CASCADE,
  day date NOT NULL,
  -- The domain's limit that day, fixed when the row is made (null: no limit of its own, the slow start off).
  cap integer CONSTRAINT sending_domain_days_cap_check CHECK (cap >= 0),
  sent integer NOT NULL DEFAULT 0 CONSTRAINT sending_domain_days_sent_check CHECK (sent >= 0),
  PRIMARY KEY (domain_id, day)
);

-- The domain a recipient's message was counted against when it was claimed (null before, and for one given back).
ALTER TABLE campaign_recipients ADD COLUMN allowance_domain_id text;
