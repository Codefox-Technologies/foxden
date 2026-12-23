-- 0023_suite_inbox: the suite's one inbox (packages/shared/src/notifications/inbox.ts). The bell's notices move onto
-- the table shape every product keeps, so Pampas' bell and Codefox Admin's merged inbox read them with the same
-- verbs. A notice is written as it reads (title, link, tone), so the old feed's event columns go with it. The old
-- feed held at most 90 days of notices and each person's topic choices; neither is carried over (a topic starts at
-- its default again). The old tables are used by nothing else.
DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS notification_preferences;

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
