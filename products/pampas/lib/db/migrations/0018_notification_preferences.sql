-- 0018_notification_preferences: each person's choices for the bell's news.
--
-- Per topic (lib/notifications/topics.ts: new responses, invited people,
-- suspected spam, failed deliveries), whether it reaches the person's in-app
-- feed and whether it is emailed to them at once ('now') or not ('off'). The
-- suite's settings modal reads and writes it through
-- /api/notifications/preferences and the shared preference store.
--
-- One row per (person, topic) they have changed; a topic with no row is its
-- default (in the feed, not emailed), so a new topic needs no backfill and
-- nobody starts getting mail on deploy. A person's rows go with them.
--
-- Additive only. Never edit an applied migration; add a new file instead.
CREATE TABLE notification_preferences (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic text NOT NULL,
  inbox boolean NOT NULL DEFAULT true,
  email_when text NOT NULL, -- 'now' | 'off' (the shared wire also knows 'digest'; Pampas offers none)
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, topic)
);
