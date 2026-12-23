-- An account's posting times (round A, the social composer, DESIGN 5.1): the days and times it normally posts at, on
-- its own clock. Add to queue puts a post at the next of these times that is free on every account it goes to. A
-- disconnected account keeps its row (its history; a new connection of the same account is offered these times).
CREATE TABLE posting_schedules (
  account_id text PRIMARY KEY REFERENCES social_accounts(id) ON DELETE CASCADE,
  -- An IANA zone, checked by isZone before it is written.
  zone text NOT NULL,
  -- [{ "d": 1..7 (Monday 1), "m": 0..1439 (minutes after midnight, five-minute steps) }], sorted, unique, at most 70.
  times jsonb NOT NULL DEFAULT '[]',
  set_by text REFERENCES users(id) ON DELETE SET NULL,
  set_at timestamptz NOT NULL DEFAULT now()
);

-- Its time was given by Add to queue: cleared by a move, Unschedule, a change back to draft and a send-back.
ALTER TABLE posts ADD COLUMN in_queue boolean NOT NULL DEFAULT false;
CREATE INDEX posts_queue_idx ON posts (publish_at) WHERE in_queue AND state IN ('scheduled', 'waiting');
