-- 0012_mcp_directives: the control-plane side of the fleet-wide MCP rail.
--
-- Admin writes desired-state deltas here; each product polls
-- /api/mcp/directives?since=<cursor>&app=<its own app id> and reconciles
-- locally. The console never RPCs a product — an admin outage or an
-- unreachable product is a poll that returns nothing, not a directive that
-- gets lost.
--
-- Idempotency is the (kind, app, subject) tuple: publishing key.disable for
-- a key that is already disabled is a no-op on the producer side, and a
-- consumer that missed a poll catches up on the next one with no re-ordering
-- risk. Highest cursor wins, same rule as the access feed.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE mcp_directives (
  id text PRIMARY KEY,

  -- Monotonic across the whole stream, not per (kind, app). Producer polls
  -- with `?since=<cursor>`. Zero-padded 20 digits, same shape as the access
  -- feed's revocation cursor — same mirror endpoint plumbing on both sides.
  cursor text NOT NULL,

  -- Discriminator. One of:
  --   key.disable      key.enable
  --   identity.disable identity.enable
  --   tool.disable     tool.enable
  --   app.limit.set
  kind text NOT NULL,

  app app_id NOT NULL,

  -- The subject the directive applies to. Only ONE of these is populated
  -- per row, determined by `kind`:
  --   key.*        → key_ref
  --   identity.*   → identity_ref
  --   tool.*       → tool
  --   app.limit.set → tool + calls_per_day
  key_ref text,
  identity_ref text,
  tool text,

  -- app.limit.set only. NULL there means "uncapped" (unset the ceiling);
  -- absent from every other kind. Bounded to keep a fat-fingered million
  -- from being persisted as a valid ceiling.
  calls_per_day integer,

  -- Free text, shown in the audit trail. Never surfaced to a caller — a
  -- refused call gets `key_disabled`, not "because you were fired".
  reason text,

  -- Who published the directive. SET NULL rather than cascade: removing an
  -- admin must never erase the record of a directive they published.
  published_by text REFERENCES identities(id) ON DELETE SET NULL,
  published_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT mcp_directives_kind_ck
    CHECK (kind IN (
      'key.disable', 'key.enable',
      'identity.disable', 'identity.enable',
      'tool.disable', 'tool.enable',
      'app.limit.set'
    )),

  -- Subject shape must match kind. A row that names both a key and a tool is
  -- ambiguous; the CHECK rejects it before the producer applier has to guess.
  CONSTRAINT mcp_directives_subject_ck CHECK (
    (kind IN ('key.disable', 'key.enable')
      AND key_ref IS NOT NULL
      AND identity_ref IS NULL AND tool IS NULL AND calls_per_day IS NULL)
    OR
    (kind IN ('identity.disable', 'identity.enable')
      AND identity_ref IS NOT NULL
      AND key_ref IS NULL AND tool IS NULL AND calls_per_day IS NULL)
    OR
    (kind IN ('tool.disable', 'tool.enable')
      AND tool IS NOT NULL
      AND key_ref IS NULL AND identity_ref IS NULL AND calls_per_day IS NULL)
    OR
    (kind = 'app.limit.set'
      AND tool IS NOT NULL
      AND key_ref IS NULL AND identity_ref IS NULL)
  ),

  CONSTRAINT mcp_directives_calls_per_day_ck
    CHECK (calls_per_day IS NULL OR (calls_per_day BETWEEN 1 AND 1000000))
);

-- Producer poll: WHERE app = ? AND cursor > ? ORDER BY cursor ASC LIMIT ?.
-- This index is the whole read path.
CREATE UNIQUE INDEX mcp_directives_app_cursor_uq
  ON mcp_directives(app, cursor);

-- Global monotonic index — assigns the next cursor as a lexicographic
-- successor of the max, so no gaps and no ties. Zero-padded 20 digits keeps
-- lexicographic and numeric order in step.
CREATE INDEX mcp_directives_cursor_idx ON mcp_directives(cursor);
