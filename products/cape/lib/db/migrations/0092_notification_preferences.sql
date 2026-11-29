-- 0092_notification_preferences: what each person wants to hear about, per topic.
--
-- The feed (0090) told every person about every kind of row its writers raise. This table is the person's own
-- choice over that feed, drawn from the bell's notification settings (the suite's modal). Each topic
-- (lib/notifications/topics.ts: worklist, callbacks, alerts) can be switched off in the feed, and emailed at
-- once or not at all — Cape sends no email today, so the choice is stored but nothing is mailed; the modal
-- says email is off for the instance and still keeps the person's choice for when it is not.
--
-- One row per (person, topic) they have changed. A topic with no row is its default (in the feed, not emailed),
-- so nobody's feed changes on deploy and a new topic needs no backfill.
--
--   notification_preferences.inbox       false: the topic no longer writes a feed row for this person
--   notification_preferences.email_when  'now' (a short email per event) or 'off'
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic text NOT NULL,
  inbox boolean NOT NULL DEFAULT true,
  email_when text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, topic)
);
