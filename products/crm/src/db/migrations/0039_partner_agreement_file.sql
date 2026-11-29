-- 0039_partner_agreement_file: let a Partner's signed agreement be an uploaded
-- FILE, not only an external `agreement_url` link. The two coexist — a partner
-- can have a Drive link, an uploaded copy, or both.
--
-- Mirrors proposals (0024): the app stores the generated on-disk name
-- (agreement_stored_name) separately from the original filename
-- (agreement_file_name) — a filesystem path is NEVER built from user input, only
-- from the generated stored_name. Files live on the same uploads volume as
-- proposals (PROPOSALS_DIR / proposals-data). Content type + size are
-- display-only.
--
-- Additive, all nullable. Never edit an applied migration; add a new file.

ALTER TABLE partners
  ADD COLUMN agreement_file_name text,
  ADD COLUMN agreement_stored_name text,
  ADD COLUMN agreement_content_type text,
  ADD COLUMN agreement_size_bytes integer;
