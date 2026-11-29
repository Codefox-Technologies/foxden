-- 0028_seed_cape_llm_routing: route Cape Calls' summaries to the model Cape pins.
--
-- Cape (`products/cape`) summarises each recorded call through this gateway
-- as app `cape`, tier `best` (stage 10, 15 Oct 2026; founder: "we will run on
-- api gateway anyway"). Cape pins `claude-opus-5-5` and checks the model the
-- gateway reports on EVERY answer: an answer from any other model fails the
-- job `llm_model_mismatch` and nothing is kept. The default routing sends
-- `best` to `claude-sonnet-5`, so without this row every Cape summary fails.
-- `claude-opus-5-5` is priced in pricing.ts in the same change.
--
-- 8192 is the `best` tier's usual ceiling; Cape asks for 4000. Only `best` is
-- seeded because it is the only tier Cape calls. The limits row is
-- `enabled=true` with NULL ceilings, the onboarding default for every product
-- (Cape keeps its own monthly AI budget, USD 50 by default, on its side).
--
-- ON CONFLICT DO NOTHING on both unique keys: an operator's choice made in the
-- console before this runs wins. Data-only, additive, idempotent. `cape` is
-- already in the app_id enum (0027). Never edit an applied migration.

INSERT INTO llm_routing_policy (id, app, tier, model, max_output_tokens) VALUES
  ('lrp_seed_cape_best', 'cape', 'best', 'claude-opus-5-5', 8192)
ON CONFLICT (app, tier) DO NOTHING;

INSERT INTO llm_app_limits (id, app, enabled) VALUES
  ('lal_seed_cape', 'cape', true)
ON CONFLICT (app) DO NOTHING;
