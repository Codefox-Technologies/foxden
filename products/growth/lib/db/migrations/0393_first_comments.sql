-- The first comment (round A, the social composer, DESIGN 5.3): text the same account posts under its own post right
-- after it. One text with a version per network: { "text": "...", "versions": { "<network>": { "text": "..." } } }.
ALTER TABLE posts ADD COLUMN first_comment jsonb;

-- One target's first comment: minted at release with its own key, sent once its target is published, exactly once.
CREATE TABLE first_comments (
  post_id text NOT NULL,
  account_id text NOT NULL,
  -- after_post: waits for its post; queued, sending; sent; failed and unknown are final (no resend: D4); not_sent: its
  -- post did not go there; with_post: it travelled in the posting service's own create call.
  state text NOT NULL DEFAULT 'after_post' CHECK (state IN ('after_post', 'queued', 'sending', 'sent', 'failed', 'unknown', 'not_sent', 'with_post')),
  -- A Bluesky record key (a TID), else '<post>:<account>:c:<time36>'.
  key text NOT NULL,
  stage jsonb NOT NULL DEFAULT '{}',
  attempts smallint NOT NULL DEFAULT 0,
  first_attempt_at timestamptz,
  lease_until timestamptz,
  next_attempt_at timestamptz,
  in_doubt boolean NOT NULL DEFAULT false,
  remote_id text,
  remote_url text,
  sent_at timestamptz,
  -- A code, as post_targets.failure, and the network's words.
  failure text,
  failure_detail text,
  PRIMARY KEY (post_id, account_id),
  FOREIGN KEY (post_id, account_id) REFERENCES post_targets (post_id, account_id) ON DELETE CASCADE
);
CREATE INDEX first_comments_due_idx ON first_comments (next_attempt_at) WHERE state IN ('queued', 'sending');
