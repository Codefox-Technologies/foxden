-- 0010_seed_recall_llm_routing: give Recall explicit routing rows with output
-- caps that match what its code actually requests — and make it a governed,
-- console-visible app like 0007 did for Fennec.
--
-- Unlike 0007 this DELIBERATELY changes effective behaviour. With no recall
-- rows, routing fell back to policy.ts `defaultRouting` (fast→1024,
-- best→4096) and `clampMaxTokens` silently halved Recall's real budgets:
--   * note enhancement asks for 8192 on tier=best (lib/anthropic.ts splits
--     notes and recap into two calls SPECIFICALLY so notes get the full 8192
--     to themselves) — clamped to 4096, so long meetings lost the tail of
--     their notes with no error anywhere;
--   * the recap asks 1500 and Arctic Sidecar asks up to 4200 on tier=fast —
--     clamped to 1024, degrading structured replies to parse-failure retries.
-- The caps below cover every call site in the product (largest fast ask:
-- 4200; largest best ask: 8192).
--
-- Model choice: best→claude-fable-5 (newest generally available model,
-- founder standing order; id verified against /v1/models and priced in
-- pricing.ts in this same change), fast stays claude-haiku-4-5. The
-- gateway-side generation timeout now scales with the output budget
-- (service.ts timeoutForOutputBudget) so the bigger budget completes instead
-- of timing out.
--
-- ON CONFLICT DO NOTHING on both unique keys (llm_routing_policy(app,tier),
-- llm_app_limits(app)): if an operator has ALREADY configured recall in the
-- console before this migration runs, their choice wins — this never
-- overwrites an operator decision.
--
-- Data-only, additive, idempotent. Never edit an applied migration; add a new
-- file instead.

INSERT INTO llm_routing_policy (id, app, tier, model, max_output_tokens) VALUES
  ('lrp_seed_recall_fast', 'recall', 'fast', 'claude-haiku-4-5', 4200),
  ('lrp_seed_recall_best', 'recall', 'best', 'claude-fable-5',   8192)
ON CONFLICT (app, tier) DO NOTHING;

INSERT INTO llm_app_limits (id, app, enabled) VALUES
  ('lal_seed_recall', 'recall', true)
ON CONFLICT (app) DO NOTHING;
