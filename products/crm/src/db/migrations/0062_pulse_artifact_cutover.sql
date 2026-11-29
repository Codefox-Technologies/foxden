-- Fennec-first cutover: stop the retired evidence-copy pipeline and forget
-- Pulse object identities that the users-preserving Pulse reset will delete.
-- Existing handoffs are cancelled as one generation: only a future stage entry
-- may create a post-reset workstream link.
UPDATE job_outbox
SET status = 'done',
    done_at = now(),
    locked_at = NULL,
    locked_by = NULL,
    lease_expires_at = NULL,
    last_error = 'Cancelled by Pulse artifact-bucket cutover'
WHERE kind IN ('pulse.opportunity_qualified', 'pulse.opportunity_signed', 'pulse.evidence_backfill', 'pulse.evidence_upserted', 'pulse.evidence_removed')
  AND status <> 'done';

-- A post-reset stage entry must be able to enqueue the stable handoff key again.
-- Retain the old job as operational history, but move its one-generation key
-- out of the live namespace before clearing the deal's Pulse link.
UPDATE job_outbox
SET idempotency_key = idempotency_key || ':cutover:' || id
WHERE kind = 'pulse.opportunity_qualified'
  AND idempotency_key ~ '^pulse-qualified:[^:]+$';

UPDATE deals
SET pulse_org_id = NULL,
    pulse_handoff_at = NULL,
    pulse_fennec_company_id = NULL,
    pulse_company_id = NULL,
    pulse_workstream_id = NULL,
    pulse_qualified_at = NULL,
    pulse_signed_at = NULL;

ALTER TABLE deals DROP COLUMN pulse_org_id;
ALTER TABLE deals DROP COLUMN pulse_signed_at;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM job_outbox
    WHERE kind IN ('pulse.opportunity_qualified', 'pulse.opportunity_signed', 'pulse.evidence_backfill', 'pulse.evidence_upserted', 'pulse.evidence_removed')
      AND status <> 'done'
  ) THEN
    RAISE EXCEPTION 'Pre-cutover Pulse jobs remain queued after cutover';
  END IF;
  IF EXISTS (
    SELECT 1 FROM job_outbox
    WHERE kind = 'pulse.opportunity_qualified'
      AND idempotency_key ~ '^pulse-qualified:[^:]+$'
  ) THEN
    RAISE EXCEPTION 'Pre-cutover Pulse qualification keys still block fresh handoffs';
  END IF;
END $$;
