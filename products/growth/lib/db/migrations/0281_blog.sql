-- The blog (lib/blog/): one blog per Growth, its categories, its posts and every version a post has been published,
-- scheduled or asked for as, and a tool's change to the blog's public parts held for a person while the hold is on.
--
-- A post's draft is one document (lib/blog/document.ts), changed in place; publishing, scheduling or a tool's ask
-- freezes the draft into a numbered version, and the live post is always exactly one of its own versions. A version's
-- document never changes once made (a trigger below holds it). Posts and categories are archived, never deleted.
-- The address of the company's own a blog may take is a page domain marked to serve it (0280).

CREATE TABLE blog (
  id text PRIMARY KEY CONSTRAINT blog_one CHECK (id = 'blog'),
  name text NOT NULL CONSTRAINT blog_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  description text NOT NULL DEFAULT '' CONSTRAINT blog_description_check CHECK (char_length(description) <= 300),
  -- Growth's own address (/b/) while null; else a page domain that serves the blog.
  domain_id text REFERENCES page_domains(id),
  -- Where the blog was before it moved, while those addresses still reach this server: they answer 301 to it.
  previous_domain_ids text[] NOT NULL DEFAULT '{}',
  -- The look and the rest of its public parts (lib/blog/blog.ts BlogLook): language, background, accent, type,
  -- header, footer, image, icon, index, feed.
  look jsonb NOT NULL,
  end_form_id text REFERENCES forms(id),
  -- A guide drawn at the end of every post; the guides area's migration adds its foreign key.
  end_guide_id text,
  CONSTRAINT blog_one_end CHECK (end_form_id IS NULL OR end_guide_id IS NULL),
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE blog_categories (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT blog_categories_name_check CHECK (char_length(name) BETWEEN 1 AND 60),
  slug text NOT NULL CONSTRAINT blog_categories_slug_check CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$'),
  description text NOT NULL DEFAULT '' CONSTRAINT blog_categories_description_check CHECK (char_length(description) <= 300),
  -- Shown in the blog's header (at most 8), in `position` order.
  in_menu boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX blog_categories_slug_key ON blog_categories (slug) WHERE archived_at IS NULL;

CREATE TABLE blog_posts (
  id text PRIMARY KEY,
  -- The post's part of its address: /b/<slug> on Growth's own address, /<slug> on the blog's domain.
  slug text NOT NULL CONSTRAINT blog_posts_slug_check CHECK (slug ~ '^[a-z0-9]([a-z0-9-]{0,78}[a-z0-9])?$'),
  -- The draft's headline, kept for lists and search.
  headline text NOT NULL DEFAULT '',
  draft jsonb NOT NULL,
  draft_updated_at timestamptz NOT NULL DEFAULT now(),
  draft_updated_by text REFERENCES users(id) ON DELETE SET NULL,
  -- The version a visitor gets; null while the post is not live.
  live_version_id text,
  -- The live version's categories, copied when it goes live, so a category's page is one indexed query.
  live_category_ids text[] NOT NULL DEFAULT '{}',
  -- When it first went live (never changes after), and when its live version did.
  first_published_at timestamptz,
  published_at timestamptz,
  published_by text REFERENCES users(id) ON DELETE SET NULL,
  -- A frozen version waiting for its time.
  scheduled_version_id text,
  scheduled_for timestamptz,
  scheduled_by text REFERENCES users(id) ON DELETE SET NULL,
  unpublished_at timestamptz,
  unpublished_by text REFERENCES users(id) ON DELETE SET NULL,
  -- { kind: 'studio', draft_id } or { kind: 'copy', post_id }.
  made_from jsonb,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT blog_posts_schedule_pair CHECK ((scheduled_version_id IS NULL) = (scheduled_for IS NULL)),
  CONSTRAINT blog_posts_archived_off CHECK (archived_at IS NULL OR (live_version_id IS NULL AND scheduled_version_id IS NULL))
);
-- One post per address among posts that are not archived (an archived post's slug is free again).
CREATE UNIQUE INDEX blog_posts_slug_key ON blog_posts (slug) WHERE archived_at IS NULL;
CREATE INDEX blog_posts_live_idx ON blog_posts (first_published_at DESC, id DESC) WHERE live_version_id IS NOT NULL;
CREATE INDEX blog_posts_categories_idx ON blog_posts USING gin (live_category_ids);
CREATE INDEX blog_posts_due_idx ON blog_posts (scheduled_for) WHERE scheduled_for IS NOT NULL;
CREATE INDEX blog_posts_list_idx ON blog_posts (updated_at DESC, id DESC);

CREATE TABLE blog_post_versions (
  id text PRIMARY KEY,
  post_id text NOT NULL REFERENCES blog_posts(id) ON DELETE CASCADE,
  -- 1, 2, 3 within its post.
  number integer NOT NULL CONSTRAINT blog_post_versions_number_check CHECK (number > 0),
  document jsonb NOT NULL,
  -- The address it was made for.
  slug text NOT NULL,
  -- The forms and guides its blocks show, so the public routes can tell a post that shows one from one that does not.
  form_ids text[] NOT NULL DEFAULT '{}',
  guide_ids text[] NOT NULL DEFAULT '{}',
  made_by text REFERENCES users(id) ON DELETE SET NULL,
  made_at timestamptz NOT NULL DEFAULT now(),
  -- The first time it went live.
  published_at timestamptz,
  -- A tool's ask to publish it (now, or at `asked_for`), while the hold is on, and a person's answer.
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  asked_for timestamptz,
  ask_note text CONSTRAINT blog_post_versions_ask_note_check CHECK (char_length(ask_note) <= 500),
  answer text CONSTRAINT blog_post_versions_answer_check CHECK (answer IN ('published', 'scheduled', 'sent_back', 'closed')),
  answered_by text REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  answer_note text CONSTRAINT blog_post_versions_answer_note_check CHECK (char_length(answer_note) <= 300),
  CONSTRAINT blog_post_versions_number_key UNIQUE (post_id, number),
  CONSTRAINT blog_post_versions_id_post_key UNIQUE (id, post_id),
  CONSTRAINT blog_post_versions_answer_needs_ask CHECK (answer IS NULL OR asked_at IS NOT NULL)
);
-- A post has at most one open ask.
CREATE UNIQUE INDEX blog_post_versions_open_ask_key ON blog_post_versions (post_id) WHERE asked_at IS NOT NULL AND answered_at IS NULL;

-- The live and the scheduled version are each one of the post's own.
ALTER TABLE blog_posts ADD CONSTRAINT blog_posts_live_fk FOREIGN KEY (live_version_id, id)
  REFERENCES blog_post_versions (id, post_id) ON DELETE SET NULL (live_version_id);
ALTER TABLE blog_posts ADD CONSTRAINT blog_posts_scheduled_fk FOREIGN KEY (scheduled_version_id, id)
  REFERENCES blog_post_versions (id, post_id) ON DELETE SET NULL (scheduled_version_id);

-- What a version is never changes: its post, its number, its document and its address stay as they were made. Only its
-- ask, its answer and when it first went live are written after.
CREATE FUNCTION blog_post_versions_keep_what_was_made() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.post_id IS DISTINCT FROM OLD.post_id OR NEW.number IS DISTINCT FROM OLD.number
     OR NEW.document IS DISTINCT FROM OLD.document OR NEW.slug IS DISTINCT FROM OLD.slug
     OR NEW.form_ids IS DISTINCT FROM OLD.form_ids OR NEW.guide_ids IS DISTINCT FROM OLD.guide_ids THEN
    RAISE EXCEPTION 'a blog post version is kept as it was made';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER blog_post_versions_keep_what_was_made BEFORE UPDATE ON blog_post_versions
  FOR EACH ROW EXECUTE FUNCTION blog_post_versions_keep_what_was_made();

-- A tool's change to the blog's public parts, held for a person while the hold is on (form_changes' pattern): the blog
-- stays as it was until a person releases exactly the change they saw on Blog settings. `change` is
-- { fields: {...} } for the blog's own parts, or { category: <id>, fields: {...} } (or { category, archive: true })
-- for a category a live post names. One open at a time.
CREATE TABLE blog_changes (
  id text PRIMARY KEY,
  change jsonb NOT NULL,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  ask_note text CONSTRAINT blog_changes_ask_note_check CHECK (char_length(ask_note) <= 500),
  answer text CONSTRAINT blog_changes_answer_check CHECK (answer IN ('released', 'sent_back', 'closed')),
  answered_by text REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  answer_note text CONSTRAINT blog_changes_answer_note_check CHECK (char_length(answer_note) <= 300)
);
CREATE UNIQUE INDEX blog_changes_open_key ON blog_changes ((true)) WHERE answered_at IS NULL;
