-- Saved words (round A, the social composer, DESIGN 5.2): captions and hashtag groups kept to insert in a post, and
-- one signature per account, added after the words of every post to it unless a post leaves it out.
CREATE TABLE post_snippets (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('caption', 'hashtags', 'signature')),
  -- At most 80 characters; a signature's is empty.
  name text NOT NULL DEFAULT '',
  -- A caption at most 3,000 characters, a hashtag group 600 (at most 30 tags), a signature 500.
  words text NOT NULL,
  -- Null: everyone's in the company; else that person's own.
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  -- Signatures only.
  account_id text REFERENCES social_accounts(id) ON DELETE CASCADE,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'signature') = (account_id IS NOT NULL))
);
CREATE UNIQUE INDEX post_snippets_signature_key ON post_snippets (account_id) WHERE kind = 'signature';
CREATE UNIQUE INDEX post_snippets_name_key ON post_snippets (kind, coalesce(owner_id, ''), lower(name)) WHERE kind <> 'signature';

-- The accounts a post leaves its signature off.
ALTER TABLE posts ADD COLUMN signature_off text[] NOT NULL DEFAULT '{}';
