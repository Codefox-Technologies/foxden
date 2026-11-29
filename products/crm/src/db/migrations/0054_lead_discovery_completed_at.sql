-- Meetings Sat is now derived from the lead lifecycle, not the calls table.
-- Record the first time each lead entered discovery_completed (a discovery sat).
ALTER TABLE leads ADD COLUMN discovery_completed_at timestamptz;

-- Backfill from the durable audit log: the earliest lead.stage_changed into
-- discovery_completed per lead. History reaches only as far back as the audit
-- table retains; earlier periods cannot be reconstructed.
UPDATE leads l
SET discovery_completed_at = a.first_at
FROM (
  SELECT entity_id, MIN(created_at) AS first_at
  FROM audit_events
  WHERE action = 'lead.stage_changed'
    AND entity_type = 'lead'
    AND after->>'status' = 'discovery_completed'
  GROUP BY entity_id
) a
WHERE l.id = a.entity_id;

-- Backs the windowed COUNT in the Meetings Sat funnel metric.
CREATE INDEX leads_discovery_completed_idx ON leads (discovery_completed_at);
