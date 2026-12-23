-- Opens and clicks are kept until deleted by default (the defaults pass, 5 Dec 2026), as listmonk and Mailchimp keep
-- campaign activity: `email_events_keep_months` NULL means "Until deleted", and the daily sweep skips it (so do the
-- revenue area's touches of an email click, a sign-up and a referral, which read the same period). A number of months
-- stays the setting a company turns on (Settings, Sending, Change tracking; `set_tracking`).
--
-- A workspace whose period nobody ever changed takes the new default; one a person set keeps what they set. A period was
-- chosen when a "tracking.changed" entry names one other than the old default of 24 months (an entry made by turning
-- tracking on or off carries the period it found; the defaults review's L3 read, edited in place: this file is on no
-- branch but the defaults pass's, and Growth has shipped to no one).

ALTER TABLE instance_settings ALTER COLUMN email_events_keep_months DROP NOT NULL;
ALTER TABLE instance_settings ALTER COLUMN email_events_keep_months SET DEFAULT NULL;
UPDATE instance_settings SET email_events_keep_months = NULL
  WHERE NOT EXISTS (SELECT 1 FROM audit_events WHERE action = 'tracking.changed' AND meta->>'keep_months' IS NOT NULL AND meta->>'keep_months' <> '24');
