-- Play 18, rung 3: a rule may PROPOSE a stage; only a person moves one.
--
-- One row per (deal, stage) ever proposed. The pair is unique, so a proposal
-- that was dismissed is never made again for that deal — a redelivered
-- signature, a re-run of the rule, a second path hearing it: all no-ops. The
-- row is what the deal page's banner reads, which is why switching the rule
-- off stops the banner too: the SOW stamp is written either way.
CREATE TABLE stage_proposals (
  id text PRIMARY KEY,
  deal_id text NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  to_stage_id text NOT NULL REFERENCES pipeline_stages(id) ON DELETE CASCADE,
  -- The stage the deal must have reached for the proposal to be confirmable;
  -- below it the banner surfaces the signature and refuses to act on it.
  min_stage_id text REFERENCES pipeline_stages(id) ON DELETE SET NULL,
  rule_id text REFERENCES automation_rules(id) ON DELETE SET NULL,
  -- What the proposal rests on: the Corsac document, its title, when it was
  -- signed and by whom (names only).
  evidence jsonb NOT NULL DEFAULT '{}',
  task_id text REFERENCES tasks(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  -- confirmed: a person made the move. dismissed: a person said not this.
  -- overtaken: the deal closed some other way first.
  resolution text CHECK (resolution IN ('confirmed', 'dismissed', 'overtaken')),
  resolved_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT stage_proposals_once UNIQUE (deal_id, to_stage_id),
  CONSTRAINT stage_proposals_resolved_ck CHECK ((resolved_at IS NULL) = (resolution IS NULL))
);

CREATE INDEX stage_proposals_open_idx ON stage_proposals (deal_id) WHERE resolved_at IS NULL;

-- The rule, shipped as a row (like play 17's paper rules) so an instance can
-- switch it off or re-point it without a deploy. Enabled, and inert until a
-- signed SOW stamps a deal — which needs Corsac, and Fennec's own SOW.
--
-- Idempotent by name, like 0079/0080: an instance that already has a rule of
-- this name keeps its own.
INSERT INTO automation_rules (id, name, trigger, conditions, actions, enabled)
SELECT v.id, v.name, v.trigger::rule_trigger, v.conditions::jsonb, v.actions::jsonb, true
FROM (VALUES
  ('rul_sow_signed_propose_won',
   'Signature: propose Closed Won when the SOW comes back signed',
   'sow_signed',
   '{}',
   '[{"type":"propose_stage","toStageSlug":"closed-won","minStageSlug":"proposal-commercials"}]')
) AS v(id, name, trigger, conditions, actions)
WHERE NOT EXISTS (SELECT 1 FROM automation_rules r WHERE r.name = v.name);
