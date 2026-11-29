-- AI runs through Codefox Admin's gateway, or standalone on Anthropic when Admin is not connected (lib/ai/config.ts),
-- and Culpeo keeps no AI spend cap of its own: Admin's per-app limits own that.
--  - The per-inbox daily run limit on staff drafts and summaries goes, with its reservations and the instance-wide
--    ones (COMMUNICATIONS_AI_INSTANCE_DAILY_LIMIT, now retired). What stays in ai_daily_budgets is the 'auto:<inbox>'
--    scope: the inbox's limit on agent replies to visitors per day, a product rule set in AI settings.
--  - ai_usage names the backend that served a run, 'admin' or 'anthropic' (older rows keep 'openrouter' or 'none').
--    It holds token counts and latency for the pilot report, never a price.
alter table ai_policies drop column daily_limit;
delete from ai_daily_budgets where scope not like 'auto:%';
alter table ai_usage drop constraint ai_usage_provider_check;
alter table ai_usage add constraint ai_usage_provider_check check (provider in ('admin', 'anthropic', 'openrouter', 'none'));
