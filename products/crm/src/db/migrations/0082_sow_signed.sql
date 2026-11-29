-- Play 18: a signed SOW is a fact the deal carries, not a query over its
-- activities. `sow_signed_at` is Corsac's completion time, written once by
-- whichever of the two paths sees the signature first (the suite rail's
-- `document.completed`, or the nightly `paper.sync`); the document it came from
-- rides beside it so the proposal, the Pulse event and the measure all read one
-- row.
ALTER TABLE deals ADD COLUMN sow_signed_at timestamptz;
ALTER TABLE deals ADD COLUMN sow_corsac_document_id text;

-- A new rule trigger, `sow_signed`, fired once per deal when the stamp above is
-- first written. Enum recreated (house rule: no ALTER TYPE ADD VALUE) via
-- rename + swap; `automation_rules.trigger` is the only column of this type and
-- has no default. Every existing value maps to itself.
ALTER TYPE rule_trigger RENAME TO rule_trigger_old;

CREATE TYPE rule_trigger AS ENUM (
  'deal_created',
  'deal_stage_changed',
  'deal_idle',
  'deal_warmth_dropped',
  'task_overdue',
  'email_opened',
  'email_clicked',
  'email_bounced',
  'contact_created',
  'sow_signed'
);

ALTER TABLE automation_rules
  ALTER COLUMN trigger TYPE rule_trigger
  USING (trigger::text::rule_trigger);

DROP TYPE rule_trigger_old;
