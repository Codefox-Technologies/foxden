-- A customer quote needs a person's tick, "We may quote them", by default (the defaults pass, 5 Dec 2026): who ticked it
-- and when are kept on the testimonial's evidence, and a withdrawal stays final. `quotes_need_release` is the workspace's
-- setting that keeps the old way (Settings, Studio, "Customer quotes need a signed release"; `set_studio_settings`):
-- then only the customer's own agreement counts, their click on their link or a release they sign in Corsac. Off.

ALTER TABLE studio_settings ADD COLUMN quotes_need_release boolean NOT NULL DEFAULT false;
