-- Cape, 0104: the suite's one inbox (packages/shared/src/notifications/inbox.ts). The bell's notices move onto the
-- table shape every product keeps, so Cape's bell and the suite's merged inbox in Admin read them with the same verbs.
-- The old feed (0090, 0093) held notices for at most 30 days and the old choices (0092) were in-app switches only;
-- neither is carried over, so everyone starts again with every topic on, as before the choice existed.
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
