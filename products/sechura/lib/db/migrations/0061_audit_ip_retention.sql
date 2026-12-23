-- Sechura Work: 0061 (lane AU, O-51; AU's second 0055 file, renumbered at Merge-P6-2 so every number is
-- unique): a security event's IP address and user agent
-- are blanked after 90 days; the event itself stays its 400 days (O-33).
--
-- security_event stays append-only for everyone (0055_audit.sql) except the retention job:
-- inside its own transaction it sets `sechura.security_event_purge = 'on'`, and may then
--   * blank `ip` and `user_agent` on rows older than 90 days, changing nothing else, and
--   * delete rows older than 400 days.
-- Anything else (another column, a younger row, a TRUNCATE) is still refused.
--
-- A file of its own rather than an edit to 0055_audit.sql, so a database that already ran that
-- one (its checksum is recorded) takes this as a new step.

CREATE OR REPLACE FUNCTION security_event_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND current_setting('sechura.security_event_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' AND OLD.at < now() - interval '400 days' THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.at < now() - interval '90 days'
       AND NEW.ip IS NULL AND NEW.user_agent IS NULL
       AND (NEW.id, NEW.workspace_id, NEW.kind, NEW.actor_id, NEW.channel, NEW.subject_id, NEW.subject_ref, NEW.detail, NEW.at)
           IS NOT DISTINCT FROM
           (OLD.id, OLD.workspace_id, OLD.kind, OLD.actor_id, OLD.channel, OLD.subject_id, OLD.subject_ref, OLD.detail, OLD.at) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'security_event is append-only';
END $$;

-- The rows the daily job still has to blank.
CREATE INDEX security_event_addressed_idx ON security_event (at) WHERE ip IS NOT NULL OR user_agent IS NOT NULL;

-- SCIM's own record (0054, lane SM) is read by the audit log as one more source (Merge-P6-2), so its
-- addresses follow the same rule (SM review O-5): under `sechura.scim_event_purge = 'on'` the SCIM
-- retention job may blank `ip` on rows older than 90 days with every other column unchanged, and
-- delete rows older than 400 (as 0054 already allowed). Anything else is still refused.
CREATE OR REPLACE FUNCTION scim_event_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_LEVEL = 'ROW' AND current_setting('sechura.scim_event_purge', true) = 'on' THEN
    IF TG_OP = 'DELETE' AND OLD.at < now() - interval '400 days' THEN
      RETURN OLD;
    END IF;
    IF TG_OP = 'UPDATE' AND OLD.at < now() - interval '90 days' AND NEW.ip IS NULL
       AND (NEW.id, NEW.workspace_id, NEW.at, NEW.channel, NEW.token_id, NEW.actor_id, NEW.action, NEW.outcome, NEW.reason, NEW.target_type, NEW.target_id, NEW.detail)
           IS NOT DISTINCT FROM
           (OLD.id, OLD.workspace_id, OLD.at, OLD.channel, OLD.token_id, OLD.actor_id, OLD.action, OLD.outcome, OLD.reason, OLD.target_type, OLD.target_id, OLD.detail) THEN
      RETURN NEW;
    END IF;
  END IF;
  RAISE EXCEPTION 'scim_event is append-only';
END $$;

CREATE INDEX scim_event_addressed_idx ON scim_event (at) WHERE ip IS NOT NULL;
