-- 0017_notifications: the in-app feed behind the admin shell's bell.
--
-- A form's events already reach the outside world through its destinations
-- (email, webhook, Fennec). None of them reaches the person sitting in the
-- dashboard. This table is that channel: one row per (user, form, event),
-- written at the moment the event happens, fanned out to the form's creator
-- and every admin (people only, never an agent).
--
-- Coalesced: while a row is unread, the next event of the same kind on the
-- same form bumps its `count` and moves it to the top instead of adding a
-- row, so a busy form shows "12 new responses", not twelve rows. The partial
-- unique index below is what makes that one INSERT ... ON CONFLICT. Once read
-- (or cleared), the next event starts a fresh row.
--
-- No personal data is copied in: `recipient_id` and `response_id` are live
-- references that null out when retention or a rights request erases them, so
-- the feed never outlives the respondent's own row. `form_name` is a snapshot
-- (the form row cascades anyway); `detail` is a destination's kind, never its
-- address.
--
-- Additive only. Never edit an applied migration; add a new file instead.
CREATE TABLE notifications (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  event text NOT NULL, -- 'response.submitted' | 'response.spam' | 'recipient.completed' | 'delivery.failed'
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  form_name text NOT NULL,
  response_id text REFERENCES responses(id) ON DELETE SET NULL, -- the latest one this row counts
  recipient_id text REFERENCES recipients(id) ON DELETE SET NULL,
  detail text,
  count integer NOT NULL DEFAULT 1,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The feed: one user's rows, newest first.
CREATE INDEX notifications_user_idx ON notifications (user_id, created_at DESC);

-- At most one unread row per (user, form, event): the coalescing target.
CREATE UNIQUE INDEX notifications_unread_uq ON notifications (user_id, form_id, event) WHERE read_at IS NULL;

-- The retention sweep (lib/retention/sweep.ts).
CREATE INDEX notifications_created_idx ON notifications (created_at);
