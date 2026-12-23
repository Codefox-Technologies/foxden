-- Review links: one post shown to someone outside, who reads it and comments without an account (lib/social/share-links.ts).
CREATE TABLE post_share_links (
  id text PRIMARY KEY,
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  -- `waiting`: a tool asked for it while the hold is on; `live`; `revoked` (turned off or turned down). Ended is ends_at.
  state text NOT NULL CHECK (state IN ('waiting', 'live', 'revoked')),
  -- SHA-256 of the token; the token itself is never stored. Null until a person releases a waiting link.
  token_digest text UNIQUE,
  days integer NOT NULL CHECK (days BETWEEN 1 AND 90),
  ends_at timestamptz,
  -- What the outside reader is shown: the post as a person approved it. Null while waiting and once it is over.
  shown jsonb,
  note text NOT NULL DEFAULT '',
  by_agent boolean NOT NULL DEFAULT false,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  released_by text REFERENCES users(id) ON DELETE SET NULL,
  released_at timestamptz,
  revoked_by text REFERENCES users(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  -- Why a waiting link was turned down.
  reason text
);
CREATE INDEX post_share_links_post_idx ON post_share_links (post_id, created_at);

-- A comment from outside is a note on the post, with the name the person gave and what they were shown.
ALTER TABLE post_notes DROP CONSTRAINT post_notes_kind_check;
ALTER TABLE post_notes ADD CONSTRAINT post_notes_kind_check CHECK (kind IN ('note', 'ask', 'sent_back', 'outside'));
ALTER TABLE post_notes
  ADD COLUMN outside_name text,
  ADD COLUMN share_link_id text REFERENCES post_share_links(id) ON DELETE SET NULL,
  -- The print of what they were shown, to say when the post has changed since.
  ADD COLUMN about_print text,
  ADD COLUMN resolved_at timestamptz,
  ADD COLUMN resolved_by text REFERENCES users(id) ON DELETE SET NULL;
