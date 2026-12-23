-- Cape, 0111: one "do not call" with Fennec, both ways (22 Dec 2026).
--
--  1. `fennec_refusals`: which of Cape's own do-not-call entries Fennec has taken, and when one it has not is tried
--     again (`lib/fennec/refusals.ts`). No row is not told yet, so every entry written before this goes to Fennec too.
--     Its own table and not `fennec_deliveries`: those are a call's events, one interaction each, dead after twelve
--     tries or a 404, and a refusal is never given up on.
--  2. `suppression_entries.removed_app`: an entry that came from Fennec ends when Fennec allows the number again, and no
--     person in Cape removed it. An entry is still removed once, and says by whom: a person or Fennec, never both. The
--     check is widened (every row there is passes it), nothing stored changes, and only a `fennec` entry can end so.

CREATE TABLE fennec_refusals (
  entry_id text PRIMARY KEY REFERENCES suppression_entries(id) ON DELETE RESTRICT,
  told_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  -- The last answer when it was not taken: an HTTP status, or 'timeout' | 'network' | 'unreadable'.
  last_code text,
  try_after timestamptz,
  CONSTRAINT fennec_refusals_code_bounded CHECK (last_code IS NULL OR char_length(last_code) <= 40)
);

ALTER TABLE suppression_entries ADD COLUMN removed_app text;
ALTER TABLE suppression_entries ADD CONSTRAINT suppression_entries_removed_app CHECK (removed_app IS NULL OR (removed_app = 'fennec' AND source = 'fennec'));
ALTER TABLE suppression_entries DROP CONSTRAINT suppression_entries_removal_whole;
ALTER TABLE suppression_entries ADD CONSTRAINT suppression_entries_removal_whole
  CHECK (num_nonnulls(removed_by, removed_app) = CASE WHEN removed_at IS NULL THEN 0 ELSE 1 END);

-- 0033's rule, with the new column in "removed once".
CREATE OR REPLACE FUNCTION suppression_entries_provenance() RETURNS trigger AS $$
BEGIN
  IF (NEW.id, NEW.version, NEW.tenant_id, NEW.scope, NEW.scope_id, NEW.e164, NEW.source, NEW.reason, NEW.added_by, NEW.interaction_id,
      NEW.effective_at, NEW.expires_at)
    IS DISTINCT FROM (OLD.id, OLD.version, OLD.tenant_id, OLD.scope, OLD.scope_id, OLD.e164, OLD.source, OLD.reason, OLD.added_by, OLD.interaction_id,
      OLD.effective_at, OLD.expires_at) THEN
    RAISE EXCEPTION 'a suppression entry''s provenance never changes; only its removal is recorded';
  END IF;
  IF OLD.removed_at IS NOT NULL AND (NEW.removed_at, NEW.removed_by, NEW.removed_app) IS DISTINCT FROM (OLD.removed_at, OLD.removed_by, OLD.removed_app) THEN
    RAISE EXCEPTION 'a suppression entry is removed once';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
