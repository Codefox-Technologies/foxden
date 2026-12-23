-- 0061_llm_deployment_limits: AI ceilings for each person and for the whole deployment, beside each app's own.
--
-- `llm_app_limits` caps each product. Nothing capped one person across every product, or the deployment as a whole,
-- and on a Foxden SaaS server the AI keys are Codefox's: one customer, or one person in it, could run up the bill.
--
-- 1. `llm_deployment_limits`: one row at most (`id = 'deployment'`). A person's calls in a rolling day and spend in a
--    rolling 30 days across every app, and the deployment's total spend in a rolling 30 days. NULL means "the default":
--    the env's plan value (`LLM_PERSON_DAILY_CALL_LIMIT`, `LLM_PERSON_MONTHLY_SPEND_CAP_USD`,
--    `LLM_TOTAL_MONTHLY_SPEND_CAP_USD`) when set, else `limits.ts`'s backstop (no total). A row can lower a plan value,
--    never raise it: `limits.ts` clamps to the env on every read. An empty table changes no call that a person's
--    backstop would not already allow.
-- 2. `llm_usage_started_idx`: the total and the person's numbers are read over every app's rows of the last 30 days on
--    each call; the index covers that read so it never touches the table.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE IF NOT EXISTS llm_deployment_limits (
  id text PRIMARY KEY DEFAULT 'deployment',
  person_daily_call_limit integer,
  person_monthly_spend_limit_micro_usd bigint,
  total_monthly_spend_limit_micro_usd bigint,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT llm_deployment_limits_single_ck CHECK (id = 'deployment'),
  CONSTRAINT llm_deployment_limits_person_daily_ck CHECK (person_daily_call_limit IS NULL OR person_daily_call_limit > 0),
  CONSTRAINT llm_deployment_limits_person_spend_ck CHECK (person_monthly_spend_limit_micro_usd IS NULL OR person_monthly_spend_limit_micro_usd > 0),
  CONSTRAINT llm_deployment_limits_total_spend_ck CHECK (total_monthly_spend_limit_micro_usd IS NULL OR total_monthly_spend_limit_micro_usd > 0)
);

CREATE INDEX IF NOT EXISTS llm_usage_started_idx ON llm_usage (started_at) INCLUDE (app, identity_id, cost_micro_usd);
