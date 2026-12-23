-- Sign-up confirmation emails take from a daily allowance of their own (lib/mail/allowance.ts), apart from the one
-- campaigns and test sends take from, so a flood of sign-ups can never use up a campaign's day. Counted beside it, in
-- the same day's row.
--
-- A burst of submits on a form while the server has no captcha keys holds that form's confirmation emails until
-- `mail_held_until` (lib/forms/signup.ts): the sign-ups are recorded and answered as ever, and nothing is mailed.
--
-- A test send is one person's: a per-person cap an hour reads test_sends by person and time.

ALTER TABLE instance_settings
  ADD COLUMN confirmation_daily_limit integer NOT NULL DEFAULT 300
  CONSTRAINT instance_settings_confirmation_daily_limit_check CHECK (confirmation_daily_limit BETWEEN 1 AND 1000000);

ALTER TABLE mail_daily_counts
  ADD COLUMN confirmations integer NOT NULL DEFAULT 0 CONSTRAINT mail_daily_counts_confirmations_check CHECK (confirmations >= 0);

ALTER TABLE forms ADD COLUMN mail_held_until timestamptz;

CREATE INDEX test_sends_user_idx ON test_sends (user_id, sent_at DESC);
