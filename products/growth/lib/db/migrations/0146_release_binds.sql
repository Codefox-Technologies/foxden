-- A signed release binds the exact words and the exact attribution (the studio review's second findings 2, 3, 7, 10 and
-- 20).
--
-- studio_settings.release_withdraw_field: the template's third box for the signer, filled with the testimonial's
-- withdraw link and locked, so the release itself says how to stop being quoted. The name box (release_name_field) is
-- now required too: it holds the name as quoted under the customer's choice and the detail line.
--
-- testimonial_releases: what the document was sent with, stored at send and compared exactly from then on:
--   text              the customer's words, exactly as locked in the document;
--   shown_as, detail  the name as quoted and the detail line as shown (empty when quoted without a name);
--   attribution_key   the testimonial's name, how it is shown and its detail as they were sent: any change while the
--                     release is out makes it stale;
--   signer_typed_by   the person who typed the signer's address, when neither the contact nor the speaker had one
--                     (otherwise the release goes only to the address the studio knows, and this is null).
-- Rows from before hold none of these, so they can never agree to anything: they close as stale at their next poll.
--
-- A release row is written before Corsac is asked (state 'sending'), then marked 'sent' with its document, or 'failed':
-- a document out for signature is never untracked. One request is open per testimonial while sending or sent. A
-- release signed on a practice (test-mode) document agrees to nothing and closes as 'practice'.
ALTER TABLE studio_settings ADD COLUMN release_withdraw_field text;

ALTER TABLE testimonial_releases
  ADD COLUMN text text,
  ADD COLUMN shown_as text,
  ADD COLUMN detail text,
  ADD COLUMN attribution_key text,
  ADD COLUMN signer_typed_by text REFERENCES users(id) ON DELETE SET NULL,
  ALTER COLUMN corsac_document_id DROP NOT NULL;

ALTER TABLE testimonial_releases DROP CONSTRAINT testimonial_releases_state_check;
ALTER TABLE testimonial_releases ADD CONSTRAINT testimonial_releases_state_check
  CHECK (state IN ('sending', 'sent', 'signed', 'declined', 'voided', 'expired', 'stale', 'withdrawn', 'failed', 'practice'));

DROP INDEX testimonial_releases_one_open;
CREATE UNIQUE INDEX testimonial_releases_one_open ON testimonial_releases (testimonial_id) WHERE state IN ('sending', 'sent');
DROP INDEX testimonial_releases_open_idx;
CREATE INDEX testimonial_releases_open_idx ON testimonial_releases (checked_at NULLS FIRST) WHERE state IN ('sending', 'sent');
