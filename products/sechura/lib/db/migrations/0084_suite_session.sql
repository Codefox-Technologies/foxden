-- Admin signs out all local sessions for one browser. Standalone sessions have no suite id.
ALTER TABLE session ADD COLUMN codefox_sid text;
CREATE INDEX session_codefox_sid ON session (codefox_sid) WHERE codefox_sid IS NOT NULL;
