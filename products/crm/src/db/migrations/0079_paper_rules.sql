-- The rules that arm play 17's first gate, shipped as rows rather than code so
-- an instance can switch them off, point them at another stage, or scope them
-- to one pipeline without a deploy.
--
-- Enabled, and inert until configured: `prepare_paper` does nothing — no row,
-- no task, no audit — while CORSAC_API_KEY is unset or no NDA template is set.
-- What turns the play on is an operator doing both, not an upgrade.
--
-- Two rules because the stage is what matters, not the event: the Opportunity
-- button creates the deal AT Qualified (`deal_created`), and a deal can be
-- dragged there later (`deal_stage_changed`). The per-deal UNIQUE row is what
-- makes it safe for both to fire on the same deal.
--
-- Idempotent by name, like `scripts/seed.ts`'s `ensureRule`: an instance that
-- already made a rule with this name keeps its own.
INSERT INTO automation_rules (id, name, trigger, conditions, actions, enabled)
SELECT v.id, v.name, v.trigger::rule_trigger, v.conditions::jsonb, v.actions::jsonb, true
FROM (VALUES
  ('rul_paper_nda_at_qualified',
   'Paper: draw the NDA when an opportunity is opened at Qualified',
   'deal_created',
   '{"stageSlug":"qualified-opportunity"}',
   '[{"type":"prepare_paper","kind":"nda"}]'),
  ('rul_paper_nda_moved_to_qualified',
   'Paper: draw the NDA when a deal is moved to Qualified',
   'deal_stage_changed',
   '{"toStageSlug":"qualified-opportunity"}',
   '[{"type":"prepare_paper","kind":"nda"}]')
) AS v(id, name, trigger, conditions, actions)
WHERE NOT EXISTS (SELECT 1 FROM automation_rules r WHERE r.name = v.name);
