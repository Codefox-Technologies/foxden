-- The suite's one inbox (packages/shared/src/notifications/inbox.ts): the bell's notices move onto the table shape
-- every product keeps, so Growth's bell and Foxden Admin's merged inbox read them with the same verbs. A notice is
-- written as it reads (its sentence, its link, its tone), so the old feed's event and subject columns go with it.
-- The old feed's rows are not carried over: nothing outside the owner's preview has run this app. The old table is
-- used by nothing else.
--
-- The two tables are INBOX_DDL, copied here and kept identical to it by hand, as every product's are.

DROP TABLE IF EXISTS notifications;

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
