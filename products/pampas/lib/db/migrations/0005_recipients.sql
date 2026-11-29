-- Pampas Forms — 0005: recipients, respondent sessions, OTP challenges, response revisions, email counters (spec §13). Normative; drizzle mirrors it.
-- No pg enums — text columns validated in the app layer.

CREATE TABLE recipients (
  id text PRIMARY KEY,
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  email text,                                   -- nulled by hard delete (§10); NOT NULL enforced at create in the app
  name text,
  token_hash text NOT NULL UNIQUE,
  auth_mode text NOT NULL DEFAULT 'link',       -- 'link' | 'otp'
  single_use boolean NOT NULL DEFAULT false,
  prefill jsonb NOT NULL DEFAULT '{}',
  status text NOT NULL DEFAULT 'created',       -- created|sent|opened|started|submitted|expired
  reminder_count integer NOT NULL DEFAULT 0,
  last_reminded_at timestamptz,
  reminders_stopped boolean NOT NULL DEFAULT false,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX recipients_form_idx ON recipients (form_id, status);

CREATE TABLE respondent_sessions (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  recipient_id text NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  response_id text REFERENCES responses(id) ON DELETE SET NULL,
  verified_email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz
);
CREATE INDEX respondent_sessions_expiry_idx ON respondent_sessions (expires_at);

CREATE TABLE otp_challenges (
  id text PRIMARY KEY,
  recipient_id text NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  code_hash text NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  attempt_count integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  consumed_at timestamptz
);
CREATE INDEX otp_challenges_recipient_idx ON otp_challenges (recipient_id, issued_at);

CREATE TABLE response_revisions (
  id text PRIMARY KEY,
  response_id text NOT NULL REFERENCES responses(id) ON DELETE CASCADE,
  answers jsonb NOT NULL,                       -- prior answers: [{ fieldId, fieldKey, value }]
  edited_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX response_revisions_response_idx ON response_revisions (response_id);

CREATE TABLE outbound_email_counters (
  day date PRIMARY KEY,
  count integer NOT NULL DEFAULT 0,
  ceiling_notified boolean NOT NULL DEFAULT false
);

ALTER TABLE responses ADD COLUMN rights_rotation integer NOT NULL DEFAULT 0;
ALTER TABLE responses ADD CONSTRAINT responses_recipient_fk
  FOREIGN KEY (recipient_id) REFERENCES recipients(id) ON DELETE SET NULL;
CREATE INDEX responses_recipient_idx ON responses (recipient_id) WHERE recipient_id IS NOT NULL;

ALTER TABLE instance_settings ADD COLUMN email_daily_ceiling integer NOT NULL DEFAULT 2000;
