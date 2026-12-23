-- A blog post drafted in the studio (the seam between the blog, DESIGN 4.10, and the studio): a studio draft may be a
-- blog post, kept as the blog's own document (head, blocks and search settings, read by the blog's `checkPost` before it
-- is stored) with the pictures it suggests beside it, never in it. It is meant for a new blog post. Using it makes a blog
-- post draft through the blog's own `createBlogPost`; nothing of it is ever published from the studio.
--
-- The kind check and the place check name every kind and place the studio has, this one added: nothing else redefines
-- either. The studio's caps (`studio_ai_calls`) are not touched: a blog post is a draft, counted and billed as one, so
-- listening's 0248 (which redefines that table's kind check to add 'reply') and this file migrate in either order and
-- neither drops the other's kind.
ALTER TABLE studio_drafts DROP CONSTRAINT studio_drafts_kind_check;
ALTER TABLE studio_drafts
  ADD CONSTRAINT studio_drafts_kind_check CHECK (kind IN ('email', 'post', 'page', 'blog_post')),
  ADD COLUMN blog_post jsonb,
  ADD CONSTRAINT studio_drafts_blog_post_check CHECK ((kind = 'blog_post') = (blog_post IS NOT NULL));
ALTER TABLE studio_drafts DROP CONSTRAINT studio_drafts_target_check;
ALTER TABLE studio_drafts
  ADD CONSTRAINT studio_drafts_target_check CHECK (target->>'place' IN ('campaign', 'journey_email', 'post', 'series_gap', 'page', 'page_block', 'blog_post'));
