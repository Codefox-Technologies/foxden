-- The blog (lib/blog/): how often its posts, its index and its categories were opened, and which sign-ups came
-- through a post.
--
-- A visit is a count per post (or the index, or a category), per UTC day, per source (a campaign tag, another site,
-- or direct), and nothing else, exactly as a page's (0121): no address, no browser string, no identifier of any
-- visitor is kept, anywhere. `target` is a post's id, 'index', or a category's id; the counts stay with the blog.
--
-- A sign-up made through a post's form block, or the blog's end-of-post form, is noted here by the blog's sign-up
-- hook (lib/blog/signup-hooks.ts), in the sign-up's own transaction, and goes with the sign-up (the contact's erase
-- removes both).

CREATE TABLE blog_visits (
  target text NOT NULL,
  day date NOT NULL,
  source text NOT NULL CONSTRAINT blog_visits_source_check CHECK (source ~ '^[a-z0-9][a-z0-9._-]{0,59}$'),
  views integer NOT NULL DEFAULT 0 CONSTRAINT blog_visits_views_check CHECK (views >= 0),
  PRIMARY KEY (target, day, source)
);

CREATE TABLE post_signups (
  signup_id text PRIMARY KEY REFERENCES form_signups(id) ON DELETE CASCADE,
  post_id text NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX post_signups_post_idx ON post_signups (post_id, created_at);
