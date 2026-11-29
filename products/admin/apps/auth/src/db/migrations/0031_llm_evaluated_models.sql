-- 0031_llm_evaluated_models: the models an owner has marked evaluated for an
-- (app, tier), so the gateway can say whether the model that answered is one.
--
-- Culpeo (communications) answers website visitors on its `fast` tier without
-- a person reviewing the reply, and an unevaluated model must never do that
-- (Culpeo #1724). The product owner (21 Oct 2026) put that guard here, beside
-- the routing that chooses the model: an owner marks a model evaluated for an
-- (app, tier) in Admin → Usage, `POST /api/llm/complete` answers
-- `evaluated: true|false` for the model it routed to, and Culpeo withholds a
-- visitor reply unless it says true. Which pairs warn before a re-route is
-- `EVALUATION_REQUIRED` in src/modules/llm/evaluated.ts.
--
-- One row per (app, tier, model), with who marked it and when. Unmarking
-- deletes the row; the audit log keeps the history, as it does for routing.
-- `marked_by` is ON DELETE SET NULL like audit_log's actor: removing a person
-- does not unmark what they marked.
--
-- No seed. The model Culpeo's live evaluation passed with is recorded in
-- Culpeo's own database (`ai_evaluations.model`, shown in its AI settings),
-- not here, so marking it is an operator step between this deploy and
-- Culpeo's (docs/llm-providers.md §Evaluated models). Until it is marked,
-- Culpeo on its new code hands every visitor to people: closed, not open.
--
-- Additive only: one new table. Never edit an applied migration.

CREATE TABLE IF NOT EXISTS llm_evaluated_models (
  id        text PRIMARY KEY,
  app       app_id NOT NULL,
  tier      llm_tier NOT NULL,
  model     text NOT NULL,
  marked_by text REFERENCES identities(id) ON DELETE SET NULL,
  marked_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT llm_evaluated_models_model_ck CHECK (length(btrim(model)) > 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS llm_evaluated_models_app_tier_model_uq
  ON llm_evaluated_models (app, tier, model);
