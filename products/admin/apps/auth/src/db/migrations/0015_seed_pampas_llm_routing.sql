-- 0015_seed_pampas_llm_routing: make Pampas Forms a first-class, GOVERNED app
-- in the LLM gateway from its first paired deploy, instead of an invisible
-- rider on the compile-time fallback — the gap 0007, 0010 and 0011 each had
-- to close after the fact for Fennec, Recall and Corsac, closed here at
-- pairing time.
--
-- Pampas calls the gateway from its AI features (`products/pampas/lib/ai/` —
-- generate, brief, summarise; all `tier: 'best'` today), signing with the
-- feed secret it holds as CODEFOX_AUTH_FEED_SECRET against
-- FEED_SECRET_PAMPAS. The route accepts it once `feedSecretFor('pampas')`
-- resolves, so without these rows the path WORKS but is ungoverned:
--   * routing falls back to policy.ts `defaultRouting`, so the model and
--     output ceiling are invisible and unchangeable from the /usage routing
--     editor;
--   * with no `llm_app_limits` row, pampas never appears in the per-app
--     controls table, so an owner cannot set its kill switch or spend cap
--     from the console without knowing to create the row by hand.
--
-- The values below MIRROR today's `defaultRouting`
-- (fast→claude-haiku-4-5/4096, best→claude-sonnet-5/8192). `fast` is seeded
-- even though Pampas calls only `best` today, deliberately — 0011's reasoning
-- reversed: the tier is one line away in any new Pampas feature, and an
-- unseeded tier is precisely how an app ends up back on the invisible
-- fallback. `realtime` is NOT seeded — Pampas has no live-assist surface, and
-- neither 0007, 0010 nor 0011 seeded it.
--
-- ON CONFLICT DO NOTHING on both unique keys (llm_routing_policy(app,tier),
-- llm_app_limits(app)): if an operator has ALREADY configured pampas in the
-- console before this migration runs, their choice wins — this never
-- overwrites an operator decision. Models are the two already priced in
-- pricing.ts.
--
-- Data-only, additive, idempotent. Never edit an applied migration; add a new
-- file instead.

INSERT INTO llm_routing_policy (id, app, tier, model, max_output_tokens) VALUES
  ('lrp_seed_pampas_fast', 'pampas', 'fast', 'claude-haiku-4-5', 4096),
  ('lrp_seed_pampas_best', 'pampas', 'best', 'claude-sonnet-5',  8192)
ON CONFLICT (app, tier) DO NOTHING;

INSERT INTO llm_app_limits (id, app, enabled) VALUES
  ('lal_seed_pampas', 'pampas', true)
ON CONFLICT (app) DO NOTHING;
