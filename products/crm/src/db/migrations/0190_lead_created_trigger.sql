-- New leads are routed by a rule the team writes (configuration plan, Later,
-- PROC-10). A new rule trigger, `lead_created`, fired once for each lead a
-- channel creates (never for a repeat enquiry folded onto an open lead), so an
-- `assign_owner` rule can give an unowned lead to a person or by rotation.
--
-- Enum recreated as 0082 did (house rule: no ALTER TYPE ADD VALUE) via rename
-- and swap; `automation_rules.trigger` is the only column of this type and has
-- no default. Every existing value maps to itself, and no rule is written:
-- an instance with no routing rule routes nothing, as today.
--
-- To undo on a test database: delete the lead_created rules, then swap the
-- type back without the value; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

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
  'sow_signed',
  'lead_created'
);

ALTER TABLE automation_rules
  ALTER COLUMN trigger TYPE rule_trigger
  USING (trigger::text::rule_trigger);

DROP TYPE rule_trigger_old;
