-- Revenue, the joins seat (5 Dec 2026; the seams review's slice 2, M8): a blog post is a thing a touch and a cost may
-- name. The blog gave its posts their own kind (`blog_posts`, ids `bpo_`), and revenue's SEAMS 3.5 promised that the
-- checks would then take it: a visit whose campaign tag's content is a post's id names the post, a sign-up through a
-- post's form names it beside its form (the touch's detail), and a cost may be entered for a post. Nothing of the
-- blog's tables changes; revenue only reads them. The last number of revenue's block, so no other seat's next file
-- takes it.

ALTER TABLE touches DROP CONSTRAINT touches_object_kind_check;
ALTER TABLE touches ADD CONSTRAINT touches_object_kind_check CHECK (object_kind IN ('campaign', 'journey', 'post', 'page', 'form', 'short_link', 'referral_program', 'blog_post'));
ALTER TABLE marketing_costs DROP CONSTRAINT marketing_costs_object_kind_check;
ALTER TABLE marketing_costs ADD CONSTRAINT marketing_costs_object_kind_check CHECK (object_kind IN ('campaign', 'journey', 'page', 'form', 'post', 'short_link', 'blog_post'));
