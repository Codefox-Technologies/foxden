-- 0011_seed_corsac_llm_routing: make Corsac Sign a first-class, GOVERNED app in
-- the LLM gateway instead of an invisible rider on the compile-time fallback.
-- Same gap 0007 closed for Fennec and 0010 closed for Recall; Corsac is the
-- last gateway caller still riding the fallback.
--
-- Corsac calls the gateway today from two places — `lib/documents/
-- invite-suggestion.ts` and `lib/autofields/party-llm.ts`, both `tier: 'fast'`
-- — signing with the feed secret it already holds (`lib/ai/client.ts`). The
-- route accepts it (`feedSecretFor('corsac')` → FEED_SECRET_CORSAC), so this is
-- purely a visibility/governance gap, not a broken path:
--   * routing falls back to policy.ts `defaultRouting`, so the model and output
--     ceiling are invisible and unchangeable from the /usage routing editor;
--   * with no `llm_app_limits` row, corsac never appears in the per-app controls
--     table, so an owner cannot set its kill switch or spend cap from the
--     console without knowing to create the row by hand.
--
-- Behaviour-preserving. The values below MIRROR today's `defaultRouting`
-- (fast→claude-haiku-4-5/4096, best→claude-sonnet-5/8192 — note these are the
-- CURRENT numbers, not the 1024/4096 pair quoted in 0007's header, which that
-- migration froze before the ceilings were raised), and the limits row is
-- `enabled=true` with NULL ceilings, i.e. exactly the effective defaults. The
-- only change is that corsac becomes an explicit, editable row.
--
-- `best` is seeded even though nothing calls it yet, deliberately: the tier is
-- one line away in any new Corsac feature, and an unseeded tier is precisely
-- how an app ends up back on the invisible fallback. `realtime` is NOT seeded —
-- Corsac has no live-assist surface, and neither 0007 nor 0010 seeded it.
--
-- ON CONFLICT DO NOTHING on both unique keys (llm_routing_policy(app,tier),
-- llm_app_limits(app)): if an operator has ALREADY configured corsac in the
-- console before this migration runs, their choice wins — this never overwrites
-- an operator decision. Models are the two already priced in pricing.ts.
--
-- Data-only, additive, idempotent. Never edit an applied migration; add a new
-- file instead.

INSERT INTO llm_routing_policy (id, app, tier, model, max_output_tokens) VALUES
  ('lrp_seed_corsac_fast', 'corsac', 'fast', 'claude-haiku-4-5', 4096),
  ('lrp_seed_corsac_best', 'corsac', 'best', 'claude-sonnet-5',  8192)
ON CONFLICT (app, tier) DO NOTHING;

INSERT INTO llm_app_limits (id, app, enabled) VALUES
  ('lal_seed_corsac', 'corsac', true)
ON CONFLICT (app) DO NOTHING;
