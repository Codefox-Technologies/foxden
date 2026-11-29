-- Play 18, rung 4 (W-6): one kickoff task per won deal, never two.
--
-- The database says "never two", not the code: a deal can be won, reopened and
-- won again, and the rule that raises it runs off an outbox job the worker may
-- run twice. A partial unique index is the one guard both of those meet.
CREATE UNIQUE INDEX tasks_one_kickoff_per_deal ON tasks (deal_id) WHERE sla_kind = 'kickoff';

-- The rule that raises it, as a row an instance can switch off or re-point.
-- Fires on the move into Closed Won — confirmed from a signed SOW or made by
-- hand — because the kickoff needs the agreed start date, which only the win
-- carries. Idempotent by name, like 0079/0080/0083.
INSERT INTO automation_rules (id, name, trigger, conditions, actions, enabled)
SELECT v.id, v.name, v.trigger::rule_trigger, v.conditions::jsonb, v.actions::jsonb, true
FROM (VALUES
  ('rul_won_kickoff_task',
   'Kickoff: a task for delivery when an opportunity is won',
   'deal_stage_changed',
   '{"toStageSlug":"closed-won"}',
   '[{"type":"create_kickoff_task"}]')
) AS v(id, name, trigger, conditions, actions)
WHERE NOT EXISTS (SELECT 1 FROM automation_rules r WHERE r.name = v.name);
