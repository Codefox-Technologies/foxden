-- Journeys and stages (round A, A4 DESIGN 8): the frequency cap. No more than cap_emails marketing emails to one person
-- in cap_days days, across campaigns and journeys; off (both null) on every install until a person who can manage turns
-- it on, on Settings, Sending. A campaign's email to someone at the cap is skipped (capped); a journey's waits, its row
-- queued until they are under it, and is skipped once held a whole window. capped_at is when a row was first held back.
-- A campaign may be let past the cap (past_cap, frozen with the send), as a journey's email step may.

ALTER TABLE instance_settings
  ADD COLUMN cap_emails integer CONSTRAINT instance_settings_cap_emails_check CHECK (cap_emails BETWEEN 1 AND 50),
  ADD COLUMN cap_days integer CONSTRAINT instance_settings_cap_days_check CHECK (cap_days BETWEEN 1 AND 90),
  ADD CONSTRAINT instance_settings_cap_check CHECK ((cap_emails IS NULL) = (cap_days IS NULL));

ALTER TABLE campaigns ADD COLUMN past_cap boolean NOT NULL DEFAULT false;

ALTER TABLE campaign_recipients ADD COLUMN capped_at timestamptz;
-- The skip reason's check widened (review L10). This file runs in one transaction, and the DROP and ADD take an
-- exclusive lock on campaign_recipients that is held until it commits; nothing in it reads the table's rows: the check
-- is added NOT VALID (0418 validates it) and the index on capped_at is built by 0419 (review N7), each in its own
-- transaction under a lock that lets reads go on.
ALTER TABLE campaign_recipients DROP CONSTRAINT campaign_recipients_skip_reason_check;
ALTER TABLE campaign_recipients ADD CONSTRAINT campaign_recipients_skip_reason_check
  CHECK (skip_reason IN ('unsubscribed', 'not_subscribed', 'basis', 'pending', 'suppressed', 'archived', 'topic_archived', 'no_address', 'erased', 'cancelled', 'capped')) NOT VALID;
