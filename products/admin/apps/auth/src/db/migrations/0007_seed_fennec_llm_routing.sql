-- 0007_seed_fennec_llm_routing: make Fennec (the CRM) a first-class, GOVERNED
-- app in the LLM gateway instead of an invisible rider on the compile-time
-- fallback.
--
-- Fennec's deal-prediction / call-signal / team-narrative features all call the
-- gateway with app='fennec'. Today `llm_routing_policy` and `llm_app_limits`
-- have no fennec row, so:
--   * routing silently falls back to policy.ts `defaultRouting` (works, but the
--     model+cap are invisible and unchangeable from the /usage routing editor);
--   * the app never appears in the per-app controls table, so an owner cannot
--     set fennec's kill switch or spend cap from the console without first
--     knowing to create a row by hand.
--
-- This seed fixes the visibility/governance gap WITHOUT changing behaviour: the
-- routing values below MIRROR `defaultRouting` (fast→claude-haiku-4-5/1024,
-- best→claude-sonnet-5/4096) and the limits row is `enabled=true` with NULL
-- ceilings — i.e. exactly the effective defaults today. The only change is that
-- fennec is now an explicit, editable row an operator can see and tune.
--
-- ON CONFLICT DO NOTHING on both unique keys (llm_routing_policy(app,tier),
-- llm_app_limits(app)): if an operator has ALREADY configured fennec in the
-- console before this migration runs, their choice wins — this never overwrites
-- an operator decision. Models are the two already priced in pricing.ts.
--
-- Data-only, additive, idempotent. Never edit an applied migration; add a new
-- file instead.

INSERT INTO llm_routing_policy (id, app, tier, model, max_output_tokens) VALUES
  ('lrp_seed_fennec_fast', 'fennec', 'fast', 'claude-haiku-4-5', 1024),
  ('lrp_seed_fennec_best', 'fennec', 'best', 'claude-sonnet-5',  4096)
ON CONFLICT (app, tier) DO NOTHING;

INSERT INTO llm_app_limits (id, app, enabled) VALUES
  ('lal_seed_fennec', 'fennec', true)
ON CONFLICT (app) DO NOTHING;
