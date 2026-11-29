-- 0019_seed_communications_llm_routing: make Culpeo a first-class, GOVERNED
-- app in the LLM gateway instead of an invisible direct-Anthropic/OpenRouter
-- caller.
--
-- Culpeo's `lib/ai/client.ts` (products/communications) now prefers the admin
-- gateway when CODEFOX_AUTH_ORIGIN/CODEFOX_AUTH_FEED_SECRET are set, signing
-- with the feed secret from this migration's companion env change
-- (`feedSecretFor('communications')` -> FEED_SECRET_COMMUNICATIONS). Both
-- tiers are seeded because both are live call sites today (reply generation
-- uses `fast`; higher-effort replies and evaluations use `best`) — unlike
-- Corsac's `best` (0011), which was seeded ahead of any caller.
--
-- Values mirror the product's own direct-provider defaults
-- (claude-haiku-4-5/4096 fast, claude-sonnet-5/8192 best) — same numbers
-- 0011/0015 used for Corsac/Pampas, already priced in pricing.ts. The limits
-- row is `enabled=true` with NULL ceilings, i.e. no cap beyond the routing
-- policy's own max_output_tokens, exactly the effective default for every
-- other product at onboarding.
--
-- ON CONFLICT DO NOTHING on both unique keys (llm_routing_policy(app,tier),
-- llm_app_limits(app)): if an operator has already configured communications
-- in the console before this migration runs, their choice wins.
--
-- Data-only, additive, idempotent. Never edit an applied migration; add a new
-- file instead.

INSERT INTO llm_routing_policy (id, app, tier, model, max_output_tokens) VALUES
  ('lrp_seed_communications_fast', 'communications', 'fast', 'claude-haiku-4-5', 4096),
  ('lrp_seed_communications_best', 'communications', 'best', 'claude-sonnet-5',  8192)
ON CONFLICT (app, tier) DO NOTHING;

INSERT INTO llm_app_limits (id, app, enabled) VALUES
  ('lal_seed_communications', 'communications', true)
ON CONFLICT (app) DO NOTHING;
