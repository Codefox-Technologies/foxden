-- 0011_mcp_call_events: the receiver side of the fleet-wide MCP audit rail.
--
-- Every MCP tool call in the estate — Fennec, Pulse, Arctic, admin's own —
-- lands here as one row. The console's /mcp/activity page reads from it; the
-- controls layer reads aggregates from it to decide what to refuse next.
--
-- STRUCTURAL RULE, ENFORCED BY A TEST (mcp-schema.test.ts): this table holds
-- no content. No arguments, no return values, no transcript excerpt. Same
-- reason llm_usage holds no prompt or completion: aggregating every MCP call
-- in the estate into one Postgres makes it the single high-value target for
-- exactly the data it must not also collect. `bytes_in` / `bytes_out` are
-- structural size metrics — an anomaly flag, not the payload.
--
-- Idempotency is (app, request_id). Producers assign request_id with no
-- coordination between apps, so the same integer from Fennec and Pulse is
-- two different calls. Same reasoning as llm_usage's 0005 migration; a global
-- unique index there was a cross-tenant DoS surface.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE mcp_call_events (
  id text PRIMARY KEY,
  app app_id NOT NULL,

  -- Producer-assigned. See table header — per-app, not global.
  request_id text NOT NULL,

  -- Product-local opaque ids. Admin does NOT join these against anything on
  -- read; the /mcp/estate view asks each product for a display label if it
  -- needs one. This is what lets Arctic (OAuth, no key table) push events
  -- with a connection id and Fennec push with a `mcp_api_keys.id` without
  -- admin caring about the difference.
  key_ref text NOT NULL,
  identity_ref text NOT NULL,

  tool text NOT NULL,

  -- 'succeeded' | 'failed' | 'refused'. 'refused' is distinct on purpose:
  -- it means the control plane (key disabled, tool disabled, limit reached)
  -- refused the call before the tool ran. Dashboarded separately so an
  -- operator can see the effect of a directive they just published.
  status text NOT NULL,

  -- safeErrorCode-shaped snake_case (^[a-z][a-z0-9_]{0,63}$). Never free text,
  -- never a provider body. NULL on success.
  error_code text,

  -- Producer clock. finished_at >= started_at is a check, not a fix-up.
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL,

  -- Structural size metrics. Bounded so a runaway can't fill the table.
  bytes_in bigint NOT NULL DEFAULT 0,
  bytes_out bigint NOT NULL DEFAULT 0,

  -- When admin received it. Different from started_at: a producer with a full
  -- outbox catches up hours late, and a dashboard filtered by started_at
  -- would surface that as a spike in the past rather than a lag now.
  received_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT mcp_call_events_status_ck
    CHECK (status IN ('succeeded', 'failed', 'refused')),
  CONSTRAINT mcp_call_events_error_shape_ck
    CHECK (error_code IS NULL OR error_code ~ '^[a-z][a-z0-9_]{0,63}$'),
  CONSTRAINT mcp_call_events_time_order_ck
    CHECK (finished_at >= started_at),
  CONSTRAINT mcp_call_events_bytes_in_ck
    CHECK (bytes_in >= 0 AND bytes_in <= 10000000),
  CONSTRAINT mcp_call_events_bytes_out_ck
    CHECK (bytes_out >= 0 AND bytes_out <= 10000000)
);

-- Idempotency guarantee — a producer's retry lands on the same row rather
-- than a duplicate. Composite so Fennec and Pulse can each generate their
-- own request_ids with no coordination.
CREATE UNIQUE INDEX mcp_call_events_app_request_id_uq
  ON mcp_call_events(app, request_id);

-- Timeline read on the activity page. Covers "all", "one app", and "one app
-- since a cursor" — the three shapes the page uses.
CREATE INDEX mcp_call_events_app_started_idx
  ON mcp_call_events(app, started_at DESC);

-- "This person's activity across every app" — the owner's people/identity
-- drill-through.
CREATE INDEX mcp_call_events_identity_idx
  ON mcp_call_events(app, identity_ref, started_at DESC);

-- "Which tool is being hammered right now" — the control decision.
CREATE INDEX mcp_call_events_tool_idx
  ON mcp_call_events(app, tool, started_at DESC);
