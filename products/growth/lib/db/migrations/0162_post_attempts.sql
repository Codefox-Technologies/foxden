-- A post's earlier attempts (lib/social/). A post that did not go and is then changed starts clean: its lines are
-- closed, and what each came to (did not go, and why) is kept here, so its history is never lost and a new release
-- makes new lines, one per account now chosen.
CREATE TABLE post_attempts (
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id text NOT NULL REFERENCES social_accounts(id),
  network text NOT NULL,
  state text NOT NULL,
  failure text,
  failure_detail text,
  attempts smallint NOT NULL DEFAULT 0,
  first_attempt_at timestamptz,
  closed_at timestamptz NOT NULL DEFAULT now(),
  closed_by text REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (post_id, account_id, closed_at)
);
