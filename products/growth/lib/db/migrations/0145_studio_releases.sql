-- Signed releases (the studio's last step): where Corsac is connected, a customer's agreement to be quoted can be a
-- release they sign in Corsac, made from the company's own template with their exact words locked in the document.
-- Settings, Studio names the template, the signer's role, the box the words go in and, if it has one, the box their name
-- goes in.
ALTER TABLE studio_settings
  ADD COLUMN release_template_id text,
  ADD COLUMN release_role text,
  ADD COLUMN release_words_field text,
  ADD COLUMN release_name_field text;

-- One request for a release: the Corsac document made for one testimonial, and where it stands. testimonial_id names a
-- row of testimonials (migration 0181, which a new database makes after this one, so there is no foreign key; the
-- studio's housekeeping removes a request whose testimonial is gone). words_key is the words the document locked: a
-- release signed for words that changed since agrees to nothing.
CREATE TABLE testimonial_releases (
  id text PRIMARY KEY,
  testimonial_id text NOT NULL,
  corsac_document_id text NOT NULL CONSTRAINT testimonial_releases_document_key UNIQUE,
  template_id text NOT NULL,
  signer_name text NOT NULL,
  signer_email text NOT NULL,
  words_key text NOT NULL,
  state text NOT NULL DEFAULT 'sent' CONSTRAINT testimonial_releases_state_check CHECK (state IN ('sent', 'signed', 'declined', 'voided', 'expired', 'stale', 'withdrawn')),
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  sent_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX testimonial_releases_testimonial_idx ON testimonial_releases (testimonial_id, sent_at DESC);
CREATE INDEX testimonial_releases_open_idx ON testimonial_releases (checked_at NULLS FIRST) WHERE state = 'sent';
-- One request out for signature per testimonial at a time.
CREATE UNIQUE INDEX testimonial_releases_one_open ON testimonial_releases (testimonial_id) WHERE state = 'sent';
