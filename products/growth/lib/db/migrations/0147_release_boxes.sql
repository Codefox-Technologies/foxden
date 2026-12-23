-- A signed release is read back box by box, and a send whose answer was lost is never left out untracked (the studio
-- review's third findings 4a and 4c).
--
-- words_box, name_box: the ids of the made document's locked boxes holding the words and the name, bound when Corsac
-- made it (each the one locked text box holding exactly what was prefilled). A completed release agrees only when each
-- of those boxes, by its id, holds exactly what was sent; another box holding the same words counts for nothing.
--
-- instantiate_body: exactly what Growth asked Corsac to make, the JSON as it was sent (text, not jsonb, which would
-- reorder its keys: Corsac holds an Idempotency-Key to the request's exact bytes), kept from before it asked, so the
-- studio's tick can ask again under the same key when the first answer was lost: Corsac then answers the document it
-- made (or makes a draft that is deleted at once), and the release is tracked or closed, never left out untracked.
ALTER TABLE testimonial_releases
  ADD COLUMN words_box text,
  ADD COLUMN name_box text,
  ADD COLUMN instantiate_body text;
