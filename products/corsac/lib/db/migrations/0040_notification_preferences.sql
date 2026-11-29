-- 0040_notification_preferences: what each person wants to hear about, per topic.
--
-- The feed (0020) told every eligible person about every lifecycle event: the document's owner and every active
-- admin. This table is the follow-up 0020 promised. Each topic (lib/notifications/topics.ts: signed, declined,
-- completed) can be switched off in the feed, and emailed at once or not at all, from the bell's notification
-- settings.
--
-- One row per (person, topic) they have changed. A topic with no row is its default (in the feed, not emailed), so
-- nobody's feed changes and nobody gets new mail on deploy, and a new topic needs no backfill.
--
--   notification_preferences.inbox       false: the topic no longer writes a feed row for this person
--   notification_preferences.email_when  'now' (a short email per event) or 'off'
CREATE TABLE notification_preferences (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic text NOT NULL,
  inbox boolean NOT NULL DEFAULT true,
  email_when text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, topic)
);
