-- Standalone AI runs on any provider the suite names (AI_PROVIDER, 3 Nov 2026), and the auto-mode gate reads an
-- evaluation recorded for the provider that serves the replies. So the check widens from Anthropic to every standalone
-- provider in @codefox/shared/ai/standalone.ts's AI_PROVIDERS. 'openrouter' stays for rows recorded before Culpeo
-- retired its own OpenRouter path; existing rows are untouched.
alter table ai_evaluations drop constraint ai_evaluations_provider_check;
alter table ai_evaluations add constraint ai_evaluations_provider_check
  check (provider in ('anthropic', 'openai', 'google', 'openrouter', 'groq', 'xai', 'openai-compatible', 'admin'));
-- Each run's usage row names the backend that served it (lib/ai/worker.ts), so it widens the same way; before, a run on
-- any provider but Anthropic was recorded as 'none'.
alter table ai_usage drop constraint ai_usage_provider_check;
alter table ai_usage add constraint ai_usage_provider_check
  check (provider in ('admin', 'anthropic', 'openai', 'google', 'openrouter', 'groq', 'xai', 'openai-compatible', 'none'));
