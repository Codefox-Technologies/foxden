-- 0013_mcp_local_state: the projected state of the MCP directive stream, for
-- admin's own MCP server to consult in the same shape products do.
--
-- Admin plays two roles on the MCP rail: the CONTROL PLANE that publishes
-- directives, and one of the PRODUCERS whose own MCP server has to respect
-- them (the console's own POST /api/mcp is a real surface with real callers).
--
-- Every other producer folds the directive stream into local state so a "may
-- I refuse this call?" check is one lookup. Admin does the same, over the
-- same shape, in the same transaction as the publish — so admin's own MCP
-- feels a directive without waiting for a poll it doesn't have.
--
-- disabled_at on mcp_api_keys is the soft-park column: distinct from
-- revoked_at (which invalidates the token) so a paused key can be un-parked
-- by an identical enable directive.
--
-- Additive only. Never edit an applied migration; add a new file instead.

ALTER TABLE mcp_api_keys
  ADD COLUMN disabled_at timestamptz;

CREATE TABLE mcp_disabled_keys (
  app app_id NOT NULL,
  key_ref text NOT NULL,
  reason text,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app, key_ref)
);

CREATE TABLE mcp_disabled_identities (
  app app_id NOT NULL,
  identity_ref text NOT NULL,
  reason text,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app, identity_ref)
);

CREATE TABLE mcp_disabled_tools (
  app app_id NOT NULL,
  tool text NOT NULL,
  reason text,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app, tool)
);

-- calls_per_day = NULL is meaningful — same nullability contract as
-- llm_app_limits.monthly_spend_limit_micro_usd: NULL = uncapped, absent
-- (no row) = never configured (uncapped by default).
CREATE TABLE mcp_tool_call_limits (
  app app_id NOT NULL,
  tool text NOT NULL,
  calls_per_day integer,
  applied_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app, tool),
  CONSTRAINT mcp_tool_call_limits_range_ck
    CHECK (calls_per_day IS NULL OR (calls_per_day BETWEEN 1 AND 1000000))
);
