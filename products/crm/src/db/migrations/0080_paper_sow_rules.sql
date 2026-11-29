-- Play 17, Gate 2: the SOW and an empty quote when a deal reaches Proposal &
-- Commercials. Same shape and the same reasoning as 0079 — rows an instance
-- can switch off, inert until CORSAC_API_KEY and a SOW template are set.
--
-- Two rules, because a deal that reaches Proposal without ever having been at
-- Qualified must still get its SOW: the qualify form lets a rep open the deal
-- at any stage (`deal_created`), and a deal is usually dragged there
-- (`deal_stage_changed`). One row per deal and kind means a deal that meets
-- both still gets one SOW and one quote.
INSERT INTO automation_rules (id, name, trigger, conditions, actions, enabled)
SELECT v.id, v.name, v.trigger::rule_trigger, v.conditions::jsonb, v.actions::jsonb, true
FROM (VALUES
  ('rul_paper_sow_moved_to_proposal',
   'Paper: draw the SOW and open a quote when a deal is moved to Proposal',
   'deal_stage_changed',
   '{"toStageSlug":"proposal-commercials"}',
   '[{"type":"prepare_paper","kind":"sow"},{"type":"prepare_quote_shell"}]'),
  ('rul_paper_sow_at_proposal',
   'Paper: draw the SOW and open a quote when an opportunity is opened at Proposal',
   'deal_created',
   '{"stageSlug":"proposal-commercials"}',
   '[{"type":"prepare_paper","kind":"sow"},{"type":"prepare_quote_shell"}]')
) AS v(id, name, trigger, conditions, actions)
WHERE NOT EXISTS (SELECT 1 FROM automation_rules r WHERE r.name = v.name);
