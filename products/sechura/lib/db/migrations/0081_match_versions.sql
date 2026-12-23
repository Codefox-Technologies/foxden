-- A dispatch can still be waiting when its trigger is replaced. Let it read
-- and advance its own transition state, even after publication (FLOW, F15).
-- Zero keeps every existing bit with the trigger live at upgrade. Only the
-- metadata for older or shadow predicates needs a distinct key.
ALTER TABLE automation_version ADD COLUMN match_version integer NOT NULL DEFAULT 0;
UPDATE automation_version v SET match_version = v.version
FROM automation a JOIN automation_version live
  ON live.automation_id = a.id AND live.version = a.current_version
WHERE v.automation_id = a.id AND v.definition->'trigger'->>'kind' = 'record.field_matches'
  AND v.definition->'trigger' IS DISTINCT FROM live.definition->'trigger';

ALTER TABLE automation_match_state
  ADD COLUMN match_version integer NOT NULL DEFAULT 0,
  DROP CONSTRAINT automation_match_state_pkey,
  ADD PRIMARY KEY (automation_id, record_id, match_version);
