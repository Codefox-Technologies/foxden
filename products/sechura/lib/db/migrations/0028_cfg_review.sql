-- Sechura — 0028: lane CFG review fixes and founder ruling 18.
--
-- * Ruling 18: a shared business calendar change reaches a PRIVATE board only
--   when that board's owner re-approves. Each SLA policy version and each
--   recurrence rule pins the calendar version current when it was approved
--   (the named calendar's, else the workspace default's). Clocks and fire
--   times on private boards use the pin; other boards follow the current
--   version as before. `calendar_pinned` tells "pinned to round the clock"
--   (no calendar existed) apart from "not pinned".
--   Existing rows are pinned to what is current now: the version each owner
--   is already running with.
-- * Review CFG-4: secret_access refused UPDATE and DELETE but not TRUNCATE.
--
-- NULL trap (spine §2): no CHECK here reads a nullable column.

ALTER TABLE sla_policy_version
  ADD COLUMN calendar_version_id uuid REFERENCES business_calendar_version(id),
  ADD COLUMN calendar_pinned boolean NOT NULL DEFAULT false;

ALTER TABLE recurrence_rule
  ADD COLUMN calendar_version_id uuid REFERENCES business_calendar_version(id),
  ADD COLUMN calendar_pinned boolean NOT NULL DEFAULT false;

UPDATE sla_policy_version v SET calendar_pinned = true, calendar_version_id = (
  SELECT bv.id FROM sla_policy p
  JOIN business_calendar c ON c.workspace_id = p.workspace_id
   AND (CASE WHEN v.calendar_id IS NOT NULL THEN c.id = v.calendar_id ELSE c.is_default AND c.archived_at IS NULL END)
  JOIN business_calendar_version bv ON bv.calendar_id = c.id AND bv.version = c.current_version
  WHERE p.id = v.policy_id
  LIMIT 1);

UPDATE recurrence_rule r SET calendar_pinned = true, calendar_version_id = (
  SELECT bv.id FROM business_calendar c
  JOIN business_calendar_version bv ON bv.calendar_id = c.id AND bv.version = c.current_version
  WHERE c.workspace_id = r.workspace_id
    AND (CASE WHEN r.calendar_id IS NOT NULL THEN c.id = r.calendar_id ELSE c.is_default AND c.archived_at IS NULL END)
  LIMIT 1);

CREATE TRIGGER secret_access_no_truncate BEFORE TRUNCATE ON secret_access
  FOR EACH STATEMENT EXECUTE FUNCTION secret_access_append_only();
