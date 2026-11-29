-- Cape Calls — 0071: three tables learn the scope rules the rest of the schema keeps (full review: database M1, M2, M9).
--
--  1. A wrap-up note (0067) is its own event's (M1): the event's call and tenant, and a `wrapup.recorded`. Three
--     independent foreign keys let a note name one call's event and file itself under another call or tenant. A
--     trigger checks it on insert and on any change of those columns (the event row is one primary-key read).
--  2. A power run (0065) is one tenant's (M2): its campaign (`campaigns (id, tenant_id)`), and its agent session as the
--     run's user's (`agent_sessions (id, user_id, tenant_id)`), the FX-18 composite-key way. `reason` is one of the
--     ten `PowerReason`s (`lib/campaigns/power.ts`) — a new reason is a migration too — and `last_attempt_id` names an
--     attempt that exists (deferred: the run and its attempt are written in one decision).
--  3. A reservation (0043) never settles below zero, and its state only moves forward (M9): held → committed |
--     released, committed → settled | released. A settled one may be re-rated (its amount and bill) but not reopened;
--     a released one is final. The engine is the only writer and does exactly this; now the database says so too.

CREATE FUNCTION wrapup_notes_scope() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM call_events e WHERE e.id = NEW.event_id AND e.type = 'wrapup.recorded'
      AND e.interaction_id = NEW.interaction_id AND e.tenant_id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'wrapup_notes: a note belongs to its own wrap-up event''s call and tenant';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER wrapup_notes_scope_trg BEFORE INSERT OR UPDATE OF event_id, interaction_id, tenant_id ON wrapup_notes
  FOR EACH ROW EXECUTE FUNCTION wrapup_notes_scope();

ALTER TABLE campaigns ADD CONSTRAINT campaigns_id_tenant_key UNIQUE (id, tenant_id);
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_id_user_tenant_key UNIQUE (id, user_id, tenant_id);
ALTER TABLE power_runs ADD CONSTRAINT power_runs_campaign_in_tenant_fk FOREIGN KEY (campaign_id, tenant_id)
  REFERENCES campaigns (id, tenant_id) ON DELETE RESTRICT;
ALTER TABLE power_runs ADD CONSTRAINT power_runs_session_of_user_fk FOREIGN KEY (agent_session_id, user_id, tenant_id)
  REFERENCES agent_sessions (id, user_id, tenant_id) ON DELETE RESTRICT;
ALTER TABLE power_runs ADD CONSTRAINT power_runs_reason_known CHECK (reason IS NULL OR reason IN ('paused', 'stopped', 'no_lead_now',
  'cap_reached', 'budget_reached', 'not_placed', 'not_available', 'session_gone', 'engine_restarted', 'campaign_not_power'));
ALTER TABLE power_runs ADD CONSTRAINT power_runs_last_attempt_fk FOREIGN KEY (last_attempt_id) REFERENCES outbound_attempts (id)
  ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE reservations ADD CONSTRAINT reservations_settled_amount_nonnegative CHECK (settled_amount IS NULL OR settled_amount >= 0);
CREATE FUNCTION reservations_forward_only() RETURNS trigger AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
      (OLD.state = 'held' AND NEW.state IN ('committed', 'released')) OR
      (OLD.state = 'committed' AND NEW.state IN ('settled', 'released'))) THEN
    RAISE EXCEPTION 'reservation % cannot go from % to %', OLD.id, OLD.state, NEW.state;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER reservations_forward_only_trg BEFORE UPDATE OF state ON reservations
  FOR EACH ROW EXECUTE FUNCTION reservations_forward_only();
