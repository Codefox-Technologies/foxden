-- Cape Calls — 0035: the lawful-call admission's evidence, made to hold (stage 3c review: C1, I2, M3).
--
--  1. Consent is evidence only on its own call's recording (C1). A `consent` record is an agent's, made on an
--     answered call that was being recorded, with the offset into that recording: `recording_id` and `offset_ms`
--     are required, and the recording must be the call's own (a composite key onto `recordings (id,
--     interaction_id)`). The write itself (`lib/outbound/consent.ts`) refuses anything else; this is the database
--     saying the same. NOT VALID: rows written before this rule stay as they were and are never read as consent
--     (the engine reads only records with a recording).
--  2. D9's setting names the one client it covers (I2, the orchestrator's ruling): Codefox's own. An "on" switch
--     without a client is refused; the engine honours a row only for calls on that client's lines.
--  3. The ledgers refuse TRUNCATE too (M3), statement-level, as UPDATE and DELETE are refused row by row. The
--     integration tests' reset is the one caller allowed through, by setting `cape.allow_ledger_truncate` for its
--     own transaction.

ALTER TABLE recordings ADD CONSTRAINT recordings_id_interaction_key UNIQUE (id, interaction_id);
ALTER TABLE consent_records ADD CONSTRAINT consent_records_recording_of_call_fk FOREIGN KEY (recording_id, interaction_id)
  REFERENCES recordings (id, interaction_id) ON DELETE RESTRICT;
ALTER TABLE consent_records ADD CONSTRAINT consent_records_consent_on_its_recording CHECK
  (kind <> 'consent' OR (source = 'on-call' AND recording_id IS NOT NULL AND offset_ms IS NOT NULL)) NOT VALID;

ALTER TABLE admission_overrides ADD COLUMN client_id text;
ALTER TABLE admission_overrides ADD CONSTRAINT admission_overrides_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id)
  REFERENCES clients (id, tenant_id) ON DELETE RESTRICT;
ALTER TABLE admission_overrides ADD CONSTRAINT admission_overrides_on_names_client CHECK (state = 'off' OR client_id IS NOT NULL) NOT VALID;

CREATE FUNCTION admission_ledger_no_truncate() RETURNS trigger AS $$
BEGIN
  IF current_setting('cape.allow_ledger_truncate', true) IS DISTINCT FROM 'on' THEN
    RAISE EXCEPTION '% is append-only (TRUNCATE refused)', TG_TABLE_NAME;
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER call_admissions_no_truncate_trg BEFORE TRUNCATE ON call_admissions
  FOR EACH STATEMENT EXECUTE FUNCTION admission_ledger_no_truncate();
CREATE TRIGGER admission_overrides_no_truncate_trg BEFORE TRUNCATE ON admission_overrides
  FOR EACH STATEMENT EXECUTE FUNCTION admission_ledger_no_truncate();
CREATE TRIGGER consent_records_no_truncate_trg BEFORE TRUNCATE ON consent_records
  FOR EACH STATEMENT EXECUTE FUNCTION admission_ledger_no_truncate();
CREATE TRIGGER registry_clearances_no_truncate_trg BEFORE TRUNCATE ON registry_clearances
  FOR EACH STATEMENT EXECUTE FUNCTION admission_ledger_no_truncate();
