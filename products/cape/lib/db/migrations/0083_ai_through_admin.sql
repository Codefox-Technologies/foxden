-- Cape Calls — 0083: all of Cape's AI runs through Codefox Admin (product owner, 21 Oct 2026: "everything is done in
-- Admin").
--
-- Cape no longer calls an AI vendor itself, chooses a model, keeps prices or holds a budget. Codefox Admin's gateway
-- does all of it: Admin → Usage routes each of Cape's tiers to a model (Cape asks for summaries on `best` and records
-- whichever model answered), Admin holds the vendor keys, prices every request in its `llm_usage`, and its per-app
-- limits (`llm_app_limits`) are Cape's ceilings. What stays in `ai_policies` is only what Cape does with calls:
-- transcribe, redact, summarise (and the language every call is in).
--
--  1. `ai_policies.stt_route`, `.llm_route` and `.monthly_budget_usd` go (with the budget's CHECK). Each row keeps its
--     switches, so a tenant that transcribed and summarised still does, on whatever Admin routes Cape to.
--  2. `call_ai.stt_route` goes: there is one way to transcribe, so a waiting call has no route to be pinned to. Waiting
--     work still has its job (`call_ai_queued_has_route`, re-made without the route as `call_ai_waiting_has_job`).
--  3. `ai_route_checks` goes: the engine's boot and hourly check of each pinnable route (Anthropic's model list on this
--     server's own key, or the gateway's routing against the pin). Admin → AI reads the gateway's status live instead.
--  4. `ai_usage.cost_usd` and `.cost_basis` may be NULL: a row written from now on records what Admin answered for a
--     call (the model, the audio or tokens) and leaves the price to Admin. Rows priced before keep their figures.
--
-- Untouched, and still readable: `transcripts.stt_route` and `call_analyses.llm_route` (each row says how it was made —
-- `gateway:transcribe` / `gateway:best` from now on), and the exclusion and failure codes older calls carry
-- (`budget_exhausted`, `route_not_pinned`, `llm_model_mismatch`, …), which nothing gives any more.

ALTER TABLE ai_policies
  DROP COLUMN stt_route,
  DROP COLUMN llm_route,
  DROP COLUMN monthly_budget_usd;

ALTER TABLE call_ai DROP CONSTRAINT call_ai_queued_has_route;
ALTER TABLE call_ai DROP COLUMN stt_route;
ALTER TABLE call_ai ADD CONSTRAINT call_ai_waiting_has_job CHECK (state NOT IN ('queued', 'transcribing', 'analysing') OR job_id IS NOT NULL);

DROP TABLE ai_route_checks;

ALTER TABLE ai_usage
  ALTER COLUMN cost_usd DROP NOT NULL,
  ALTER COLUMN cost_basis DROP NOT NULL,
  ALTER COLUMN cost_basis DROP DEFAULT;
