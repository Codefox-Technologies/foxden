-- Post templates and colour tags. A template is a whole post kept to start another from: it holds no time and no
-- release, and nothing publishes it. A tag labels posts so they can be found; it is never part of what goes out, so
-- neither table touches a post's version.
CREATE TABLE post_templates (
  id text PRIMARY KEY,
  name text NOT NULL,
  -- Null: everyone's in the company; else that person's own.
  owner_id text REFERENCES users(id) ON DELETE CASCADE,
  -- Whose posts it starts: the company's, or (a person's own template only) their own.
  voice text NOT NULL DEFAULT 'company' CHECK (voice IN ('company', 'me')),
  account_ids text[] NOT NULL DEFAULT '{}',
  -- The post's words, versions, first comment, network options, link, pictures and video, as Duplicate copies them.
  content jsonb NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (voice = 'company' OR owner_id IS NOT NULL)
);
CREATE UNIQUE INDEX post_templates_name_key ON post_templates (coalesce(owner_id, ''), lower(name));

CREATE TABLE post_tags (
  id text PRIMARY KEY,
  name text NOT NULL,
  -- One of the theme's tag colours, by name (lib/social/tags.ts); never a hex value.
  colour text NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX post_tags_name_key ON post_tags (lower(name));

CREATE TABLE post_tag_links (
  post_id text NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  tag_id text NOT NULL REFERENCES post_tags(id) ON DELETE CASCADE,
  PRIMARY KEY (post_id, tag_id)
);
CREATE INDEX post_tag_links_tag_idx ON post_tag_links (tag_id);
