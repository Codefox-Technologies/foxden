-- 0090_notifications: the bell's per-person feed (CC-31, lib/notifications/notify.ts).
--
-- A row is written in the engine decision that commits the event it reports (`decide`'s `event`), so it commits or
-- rolls back with the change: a voicemail or missed call on the worklist, a callback falling due, callbacks a lead
-- gave someone, and an alert a lead or admin should see. Never to an agent principal or a deactivated account.
--
--   kind     'voicemail' | 'missed' | 'callback_due' | 'team_callback_due' | 'callback_given' | 'alert'
--   subject  what one unread row stands for within its kind: the alert's kind, the giver of callbacks, '' otherwise
--   count    how many events the unread row stands for ("3 new voicemails"); a read row is history and is not added to
--
-- One unread row per (person, kind, subject): the partial unique index is what the writer's ON CONFLICT counts on.
-- Rows are pruned 30 days after they are written, on the person's next read.
CREATE TABLE IF NOT EXISTS notifications (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('voicemail', 'missed', 'callback_due', 'team_callback_due', 'callback_given', 'alert')),
  subject text NOT NULL DEFAULT '',
  count integer NOT NULL DEFAULT 1 CHECK (count > 0),
  actor_name text,
  title text,
  detail text,
  tone text CHECK (tone IN ('urgent', 'warning', 'info')),
  interaction_id text,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS notifications_user_idx ON notifications (user_id, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS notifications_unread_uq ON notifications (user_id, kind, subject) WHERE read_at IS NULL;
