-- 0006_llm_app_limits: per-app usage control for the LLM gateway — a kill
-- switch and two spend/volume ceilings an owner can set from the console.
--
-- 0004 deliberately left these out ("no enabled/quota/throttle column — rate
-- limiting and a kill switch are out of scope for this pass"), and said the
-- way to add them later was a migration rather than a repurposed column. This
-- is that migration.
--
-- A SEPARATE TABLE from llm_routing_policy, not columns on it. Routing is
-- keyed (app, tier) — a limit is per app, and hanging it off a (app, tier)
-- row would mean either two rows disagreeing about whether an app is enabled,
-- or a limit that silently does nothing until somebody configures routing for
-- that exact tier. The gateway's control plane and its routing table answer
-- different questions.
--
-- Additive only: no existing table is altered.
--
-- Never edit an applied migration; add a new file instead.

CREATE TABLE llm_app_limits (
  id text PRIMARY KEY,
  app app_id NOT NULL,

  -- The kill switch. Refuses at the gateway with 403 app_disabled, which is
  -- strictly better than the previous only option (unset ANTHROPIC_API_KEY and
  -- redeploy) because that one is estate-wide: it stops the app that is
  -- misbehaving, not every product at once.
  enabled boolean NOT NULL DEFAULT true,

  -- NULL means "use the compile-time default in limits.ts", never "unlimited".
  -- An operator who wants a specific ceiling sets a number; an operator who has
  -- never opened this editor keeps the hardcoded backstop that shipped in 0004.
  daily_call_limit integer,

  -- Rolling-30-day spend ceiling in integer micro-USD (1,000,000 = $1) — the
  -- same unit and the same window as the console's dashboard, so the number an
  -- operator sets is the number they watch. NULL is genuinely uncapped here:
  -- there is no sane compile-time dollar figure for an estate whose bill is a
  -- business decision, and the daily call ceiling above is the backstop that
  -- makes "uncapped" not mean "unbounded".
  monthly_spend_limit_micro_usd bigint,

  updated_at timestamptz NOT NULL DEFAULT now(),

  -- Both ceilings are positive-or-absent. Zero would be an ambiguous way to
  -- spell "disabled" when `enabled` already says it unambiguously, and a
  -- negative ceiling refuses every call in a way no operator meant.
  CONSTRAINT llm_app_limits_daily_call_limit_ck
    CHECK (daily_call_limit IS NULL OR daily_call_limit > 0),
  CONSTRAINT llm_app_limits_monthly_spend_ck
    CHECK (monthly_spend_limit_micro_usd IS NULL OR monthly_spend_limit_micro_usd > 0)
);

-- One row per app: the gateway reads this by app on every call, and two rows
-- for one app would make "is this app enabled" depend on row order.
CREATE UNIQUE INDEX llm_app_limits_app_uq ON llm_app_limits(app);
