-- 0004_llm_gateway: the admin LLM gateway's own tables — a metering table and
-- a routing-policy table. See the centralization plan
-- (2026-07-30-llm-admin-gateway-plan.md) for why this service now holds the
-- estate's one Anthropic credential.
--
-- Additive only: no existing table is altered.
--
-- Never edit an applied migration; add a new file instead.

CREATE TYPE llm_tier AS ENUM ('fast', 'best');
CREATE TYPE llm_usage_status AS ENUM ('started', 'succeeded', 'failed');
CREATE TYPE llm_attribution AS ENUM ('resolved', 'unresolved');

-- ── Usage meter ──────────────────────────────────────────────────────
-- Append-only. NO content column, ever — no prompt, no completion, no
-- transcript excerpt. Routing every product's LLM traffic through one
-- service must not also make this service's database the estate's single
-- highest-value content target. tests/integration/llm-schema.test.ts
-- enumerates information_schema.columns and asserts this structurally.
--
-- Two-phase: a 'started' row is inserted before the provider call so a
-- mid-flight crash still leaves evidence a call was attempted; it is updated
-- to 'succeeded'/'failed' afterward, best-effort — a failed finish must never
-- fail the completion it is recording.
CREATE TABLE llm_usage (
  id text PRIMARY KEY,
  app app_id NOT NULL,
  -- Nullable: an unresolved attribution (no matching app_identities row)
  -- still proceeds and still gets billed. ON DELETE SET NULL, never CASCADE —
  -- usage history must outlive the org.
  org_id text REFERENCES orgs(id) ON DELETE SET NULL,
  attribution llm_attribution NOT NULL,
  tier llm_tier NOT NULL,
  -- The concrete model the request actually resolved to, via policy.ts.
  model text NOT NULL,

  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cache_write_tokens integer NOT NULL DEFAULT 0,
  cache_read_tokens integer NOT NULL DEFAULT 0,

  -- Integer micro-USD (1,000,000 = $1). NULL, never 0, when pricing.ts does
  -- not recognize the model — this column must be able to say "we don't
  -- know" without lying that the call was free.
  cost_micro_usd bigint,
  -- The per-MTok rate snapshot this row was actually priced at, so a later
  -- price change cannot rewrite what a historical row is reported to cost.
  input_rate_micro_usd_per_mtok bigint,
  output_rate_micro_usd_per_mtok bigint,
  cache_write_rate_micro_usd_per_mtok bigint,
  cache_read_rate_micro_usd_per_mtok bigint,

  status llm_usage_status NOT NULL DEFAULT 'started',
  -- safeErrorCode(...)-shaped, never free text — never the provider body.
  error_code text,
  -- Client-supplied idempotency key. UNIQUE below so a legitimate client-side
  -- retry of the same logical request cannot double-bill.
  request_id text NOT NULL,

  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,

  -- An unresolved attribution never carries an org; a resolved one always
  -- does. Mirrors access_events_reason_ck's pairing-by-CHECK pattern.
  CONSTRAINT llm_usage_attribution_ck
    CHECK ((attribution = 'unresolved') = (org_id IS NULL)),
  -- A row is only 'started' before it has a finish time, and only
  -- 'succeeded'/'failed' after one.
  CONSTRAINT llm_usage_finished_ck
    CHECK ((status = 'started') = (finished_at IS NULL))
);

CREATE UNIQUE INDEX llm_usage_request_id_uq ON llm_usage(request_id);
CREATE INDEX llm_usage_app_started_idx ON llm_usage(app, started_at);
CREATE INDEX llm_usage_org_started_idx ON llm_usage(org_id, started_at);

-- ── Routing policy ───────────────────────────────────────────────────
-- Which model serves an (app, tier) pair. policy.ts resolves this with a
-- hardcoded compile-time fallback for a missing or malformed row — this
-- table being empty must never brick a product's AI feature.
--
-- Deliberately NO enabled/quota/throttle column. Rate limiting and a kill
-- switch are explicitly out of scope for this pass (see the plan's Risk
-- section); adding either later is a migration, not a repurposed column.
CREATE TABLE llm_routing_policy (
  id text PRIMARY KEY,
  app app_id NOT NULL,
  tier llm_tier NOT NULL,
  model text NOT NULL,
  max_output_tokens integer NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX llm_routing_policy_app_tier_uq ON llm_routing_policy(app, tier);
