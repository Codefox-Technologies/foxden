-- Library, 0105: notices move onto the suite's one inbox (packages/shared/src/notifications/inbox.ts). Every
-- product keeps the same two tables, so Admin's bell can read Library's notices with the same verbs as anyone's.
--
-- What goes, on purpose:
--   * `notifications`, the old feed: its entries are not carried over. A notice is now written already rendered
--     (its sentence and its link), so an old row, which stored what it was about and was drawn at reading, has
--     nothing to become. People start with an empty inbox.
--   * `notification_choices`, each person's choice per topic: they start from the topics' defaults again. The
--     choices live in `inbox_choices` from here on.
--   * `notice_default_choices`, an organisation's default per topic: topics have one default for everyone now.
--   * `digests`, the record of each digest sent: the digest is one mail a day at one hour for the whole install
--     (LIBRARY_DIGEST_HOUR in LIBRARY_DEFAULT_TIME_ZONE), taken from the inbox, so nothing keeps a per-person
--     schedule. Their columns go with it: `notice_settings.digest`, `digest_hour`, `time_zone` and `ai_mentions`
--     (a mention an AI makes is its own topic, `mention-ai`), and `notice_defaults.digest_hour`.
-- What stays: `notice_settings.watch_own` and `waiting_every`, and `notice_defaults` (the organisation's time zone,
-- how often what waits is summed up, and when a wait is long), which are not about notices.
--
-- The delivery lane's old jobs for mail that no longer has a template are put away: `room-alert` (a room's alert
-- now travels as any notice, `library.deliver.email.notice`) and a digest job for a person's old schedule.

DROP TABLE IF EXISTS notifications;
DROP TABLE IF EXISTS notification_choices;
DROP TABLE IF EXISTS notice_default_choices;
DROP TABLE IF EXISTS digests;

ALTER TABLE notice_settings
  DROP COLUMN digest,
  DROP COLUMN digest_hour,
  DROP COLUMN time_zone,
  DROP COLUMN ai_mentions;
ALTER TABLE notice_defaults DROP COLUMN digest_hour;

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

UPDATE job_outbox SET status = 'done', done_at = now(), locked_by = NULL, locked_at = NULL, lease_expires_at = NULL
 WHERE kind IN ('library.deliver.email.room-alert', 'library.deliver.email.digest')
   AND status IN ('pending','failed','running');
