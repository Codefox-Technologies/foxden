-- Company capture from the browser extension dedups on the canonical LinkedIn
-- company URL, so that lookup gets an index (mirrors 0042 for contacts).
-- Not unique: dedup is lookup-then-decide, and a row may legitimately be created
-- by name before its LinkedIn URL is ever known.
CREATE INDEX IF NOT EXISTS companies_linkedin_url_idx ON companies (linkedin_url);
