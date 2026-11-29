-- Index the LinkedIn URL so the capture flow can answer "is this person already
-- in the CRM?" before creating a duplicate (Bastian's extension, 2026-08-12). A
-- plain index, not unique: existing rows may hold non-canonical or duplicate URLs,
-- and the capture flow canonicalizes new writes, so dedup is a lookup-then-decide,
-- not a hard DB constraint.
CREATE INDEX IF NOT EXISTS contacts_linkedin_url_idx ON contacts (linkedin_url);
