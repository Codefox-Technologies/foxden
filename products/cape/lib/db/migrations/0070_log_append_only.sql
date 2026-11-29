-- Cape Calls — 0070: the call log and the access log are append-only as a database fact (full review: database I1,
-- security M2).
--
-- `call_events` is the log everything else projects from (0003) and is kept for good (0067); `access_log` is the
-- operator audit trail (0014). Nothing in the product changes or removes a row of either, but nothing stopped it: the
-- runtime login held UPDATE and DELETE on both (`scripts/runtime-role.mjs` now revokes them, and the engine's boot check
-- refuses a login that has them), and no trigger guarded them, as 0029/0034/0035 guard the admission ledgers.
--
-- These triggers are the second layer, against a login that owns the tables. The integration tests are the one caller
-- allowed through, each in its own transaction: `cape.allow_log_rewrite` for a test that back-dates the log, and 0035's
-- `cape.allow_ledger_truncate` for the reset between tests. Any login may set either setting; the hatch is no hole for
-- `cape_app`, which holds no UPDATE, DELETE or TRUNCATE on these tables to begin with.

CREATE FUNCTION log_append_only() RETURNS trigger AS $$
BEGIN
  IF current_setting('cape.allow_log_rewrite', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '% is append-only (% refused)', TG_TABLE_NAME, TG_OP;
  END IF;
  RETURN CASE TG_OP WHEN 'DELETE' THEN OLD ELSE NEW END;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER call_events_append_only_trg BEFORE UPDATE OR DELETE ON call_events
  FOR EACH ROW EXECUTE FUNCTION log_append_only();
CREATE TRIGGER access_log_append_only_trg BEFORE UPDATE OR DELETE ON access_log
  FOR EACH ROW EXECUTE FUNCTION log_append_only();
CREATE TRIGGER call_events_no_truncate_trg BEFORE TRUNCATE ON call_events
  FOR EACH STATEMENT EXECUTE FUNCTION admission_ledger_no_truncate();
CREATE TRIGGER access_log_no_truncate_trg BEFORE TRUNCATE ON access_log
  FOR EACH STATEMENT EXECUTE FUNCTION admission_ledger_no_truncate();
