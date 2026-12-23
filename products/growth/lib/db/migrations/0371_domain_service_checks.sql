-- Each sending domain checked on each mail service (round A, delivery, DESIGN 4.2 and 8B, 4 Dec 2026): Amazon SES reads
-- its own verification, Postmark its DKIM selector and Return-Path, another mail server SPF where its bounces go.
-- `sending_domains.status`, `checks`, `checked_at`, `passes_in_row` and `fails_in_row` keep meaning the domain on the
-- main service, written in the same transaction as the main's row here, so every reader of them is unchanged.

CREATE TABLE domain_service_checks (
  domain_id text NOT NULL REFERENCES sending_domains(id),
  service_id text NOT NULL REFERENCES mail_services(id),
  status text NOT NULL DEFAULT 'unchecked' CONSTRAINT domain_service_checks_status_check CHECK (status IN ('unchecked', 'passing', 'failing')),
  checks jsonb,
  -- Postmark's and a mail server's: the selector the service signs with.
  dkim_selector text CONSTRAINT domain_service_checks_selector_check CHECK (char_length(dkim_selector) <= 63),
  checked_at timestamptz,
  passes_in_row integer NOT NULL DEFAULT 0,
  fails_in_row integer NOT NULL DEFAULT 0,
  PRIMARY KEY (domain_id, service_id)
);
CREATE INDEX domain_service_checks_service_idx ON domain_service_checks (service_id);

INSERT INTO domain_service_checks (domain_id, service_id, status, checks, dkim_selector, checked_at, passes_in_row, fails_in_row)
  SELECT id, 'msv_suite', status, checks, dkim_selector, checked_at, passes_in_row, fails_in_row FROM sending_domains;
