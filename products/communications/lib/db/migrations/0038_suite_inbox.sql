-- 0038_suite_inbox: the bell moves onto the suite's one inbox (packages/shared/src/notifications/inbox.ts), whose
-- verbs the routes, the MCP tools and Admin's merged inbox all call. A notice is now written as it reads (title, body,
-- link), so the three tables of 0033 and 0034 (the feed, each person's choices, the email outbox) are dropped and the
-- inbox's two take their place. The old feed held at most 30 days of notices and each person's per-topic choices; none
-- of it is carried over, so everyone starts from the topics' defaults (in the bell, no email).
DROP TABLE IF EXISTS staff_notification_emails;
DROP TABLE IF EXISTS staff_notification_preferences;
DROP TABLE IF EXISTS staff_notifications;

CREATE TABLE IF NOT EXISTS inbox_notices (
  id text PRIMARY KEY,
  user_id text NOT NULL,
  topic text NOT NULL,
  title text NOT NULL,
  body text,
  href text,
  actor_name text,
  tone text,
  group_key text,
  count integer NOT NULL DEFAULT 1,
  in_inbox boolean NOT NULL DEFAULT true,
  emailed_at timestamptz,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS inbox_notices_user_idx ON inbox_notices (user_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS inbox_notices_group_uq ON inbox_notices (user_id, group_key) WHERE read_at IS NULL AND group_key IS NOT NULL;
CREATE TABLE IF NOT EXISTS inbox_choices (
  user_id text NOT NULL,
  topic text NOT NULL,
  inbox boolean NOT NULL,
  email_when text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, topic)
);
