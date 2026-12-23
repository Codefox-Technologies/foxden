-- Growth, 0004: the in-app feed behind the rail's bell, in the shape the suite's notification store drives
-- (packages/shared/src/notifications/store.ts): one row per person per piece of news, read when opened or ticked.
--
-- Pampas' and Corsac's table without their records: `subject_type` and `subject_id` name what the news is about
-- (live references a later feature keeps), `subject_name` is a snapshot so a row survives a rename, and `href` is
-- where opening it goes. Nothing writes here yet: the first feature that has news to tell does, with its topic.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE notifications (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event text NOT NULL,
  subject_type text,
  subject_id text,
  subject_name text,
  href text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The feed: one person's rows, newest first.
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);
-- The unread badge.
CREATE INDEX notifications_unread_idx ON notifications (user_id) WHERE read_at IS NULL;
