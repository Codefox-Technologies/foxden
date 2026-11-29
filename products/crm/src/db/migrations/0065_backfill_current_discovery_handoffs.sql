-- 0062 deliberately cleared every pre-cutover Pulse identity and only allowed a
-- future stage entry to recreate it. That left opportunities which were already
-- in the configured qualification stage without a Discovery channel. Reconcile
-- the current source of truth once: every open, qualified opportunity with the
-- required company and owner gets the same live handoff key used by application
-- code. The outbox remains the only writer to Pulse.

UPDATE deals d
SET pulse_fennec_company_id = d.company_id,
    updated_at = now()
FROM pipeline_stages ps
WHERE d.stage_id = ps.id
  AND ps.pulse_handoff_trigger = true
  AND d.status = 'open'
  AND d.company_id IS NOT NULL
  AND d.owner_id IS NOT NULL
  AND d.pulse_discovery_channel_id IS NULL
  AND d.pulse_fennec_company_id IS NULL;

INSERT INTO job_outbox (
  id,
  kind,
  payload,
  run_at,
  status,
  attempts,
  max_attempts,
  idempotency_key,
  created_at
)
SELECT
  'job_discovery_backfill_' || d.id,
  'pulse.opportunity_qualified',
  jsonb_build_object(
    'eventId', 'evt_discovery_backfill_' || d.id,
    'eventType', 'opportunity.qualified',
    'version', 1,
    'occurredAt', to_char(d.stage_entered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'data', jsonb_build_object(
      'fennecCompanyId', c.id,
      'companyName', c.name,
      'fennecOpportunityId', d.id,
      'opportunityName', d.title,
      'opportunityUrl', 'https://crm.codefox.ai/deals/' || d.id,
      'owner', jsonb_build_object(
        'fennecUserId', u.id,
        'name', u.name,
        'email', u.email
      ),
      'qualifiedAt', to_char(d.stage_entered_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
    )
  ),
  now(),
  'pending',
  0,
  5,
  'pulse-qualified:' || d.id,
  now()
FROM deals d
INNER JOIN pipeline_stages ps ON ps.id = d.stage_id AND ps.pulse_handoff_trigger = true
INNER JOIN companies c ON c.id = d.company_id
INNER JOIN users u ON u.id = d.owner_id
WHERE d.status = 'open'
  AND d.pulse_discovery_channel_id IS NULL
ON CONFLICT (idempotency_key) DO NOTHING;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM deals d
    INNER JOIN pipeline_stages ps ON ps.id = d.stage_id AND ps.pulse_handoff_trigger = true
    WHERE d.status = 'open'
      AND d.company_id IS NOT NULL
      AND d.owner_id IS NOT NULL
      AND d.pulse_discovery_channel_id IS NULL
      AND NOT EXISTS (
        SELECT 1 FROM job_outbox j
        WHERE j.kind = 'pulse.opportunity_qualified'
          AND j.idempotency_key = 'pulse-qualified:' || d.id
      )
  ) THEN
    RAISE EXCEPTION 'A current qualified opportunity still lacks a live Discovery handoff';
  END IF;
END $$;
