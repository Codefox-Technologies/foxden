-- Studio everywhere (studio-2, DESIGN 5.1): a studio draft is an email, a post or a page, and says where it is meant to
-- go. An email keeps its document where it was; a post's words (its main text, a version per network, its one link, the
-- accounts it was written for and a picture idea) and a page's (its document, picture ideas and the form it carries) are
-- each a column of their own, and the pairing checks hold that a draft has exactly the content of its kind.
--
-- target: where the draft is meant to go, { place, ...ids }: a campaign (every email before this), a journey's email,
-- a post, a series' empty week (with the planned instant), a page, or one block of a page. sources: the things inside
-- Growth it read (a sent campaign, a live page, an earlier post), by id and title, never their text; material stays in
-- `read`. testimonial_ids: the agreed testimonials it placed, so a withdrawal reaches a draft that waits.
ALTER TABLE studio_drafts DROP CONSTRAINT studio_drafts_kind_check;
ALTER TABLE studio_drafts
  ADD CONSTRAINT studio_drafts_kind_check CHECK (kind IN ('email', 'post', 'page')),
  ALTER COLUMN document DROP NOT NULL,
  ADD COLUMN post jsonb,
  ADD COLUMN page jsonb,
  ADD COLUMN target jsonb NOT NULL DEFAULT '{"place":"campaign"}'::jsonb,
  ADD COLUMN sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN testimonial_ids text[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT studio_drafts_email_check CHECK ((kind = 'email') = (document IS NOT NULL)),
  ADD CONSTRAINT studio_drafts_post_check CHECK ((kind = 'post') = (post IS NOT NULL)),
  ADD CONSTRAINT studio_drafts_page_check CHECK ((kind = 'page') = (page IS NOT NULL)),
  ADD CONSTRAINT studio_drafts_target_check CHECK (target->>'place' IN ('campaign', 'journey_email', 'post', 'series_gap', 'page', 'page_block'));

-- The testimonials an email drafted before this quotes, read from its own quote blocks.
UPDATE studio_drafts SET testimonial_ids = ARRAY(
  SELECT DISTINCT b->>'testimonialId' FROM jsonb_array_elements(document->'blocks') b
   WHERE b->>'type' = 'quote' AND coalesce(b->>'testimonialId', '') <> ''
) WHERE document IS NOT NULL;

-- Your drafts by kind, and the calendar's ghost card: the ready draft waiting for a series' empty week.
CREATE INDEX studio_drafts_kind_idx ON studio_drafts (made_for, state, kind, created_at DESC);
CREATE INDEX studio_drafts_gap_idx ON studio_drafts ((target->>'series_id'), (target->>'day'))
  WHERE target->>'place' = 'series_gap' AND state = 'ready';
-- A testimonial's withdrawal finds the ready drafts that quote it.
CREATE INDEX studio_drafts_testimonials_idx ON studio_drafts USING gin (testimonial_ids) WHERE state = 'ready';
