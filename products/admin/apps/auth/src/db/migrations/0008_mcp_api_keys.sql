-- 0008_mcp_api_keys: personal bearer credentials for this service's own MCP
-- server (POST /api/mcp), so an administrator can drive the console from
-- Claude instead of clicking.
--
-- ONE ROW PER KEY, NOT PER IDENTITY. A person keeps a key per client (laptop,
-- desktop, a CI runner) and revokes one without disturbing the others, which
-- is the whole point of naming them.
--
-- No `role` column, deliberately. The caller's powers are their live
-- `management` grant read at authentication time — a role copied onto the key
-- would be a second, staler answer to "what may this person do", and the
-- staleness would always favour the key: demoting somebody in the console
-- would leave their MCP key holding the powers they used to have.
--
-- The raw key never lands here. Only `token_hash` = HMAC(key, purposeKey('mcp'))
-- — the same scheme as console sessions, under a DIFFERENT purpose so a leaked
-- MCP key cannot be presented as a session cookie.
--
-- Additive only: no existing table is altered.
--
-- Never edit an applied migration; add a new file instead.

CREATE TABLE mcp_api_keys (
  id text PRIMARY KEY,

  -- Cascade: an identity that is deleted takes its credentials with it. There
  -- is no world in which a key outlives the person it authenticates as.
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,

  -- HMAC-SHA256, hex. Unique because two rows with one hash would make
  -- authentication depend on row order — and because a collision here is
  -- either a bug or a duplicate insert, never a legitimate state.
  token_hash text NOT NULL UNIQUE,

  -- What the person called it ("laptop"). Free text, shown back to them and to
  -- an administrator on the console's MCP page.
  label text NOT NULL,

  -- First 12 characters of the raw key (`cfa_` + 8), so a person with three
  -- keys can tell which one their client is presenting without unmasking
  -- anything. A prefix is not a credential: the remaining entropy is 256 bits.
  prefix text NOT NULL,

  last_used_at timestamptz,

  -- Revoked rather than deleted: the audit trail refers to key ids, and a
  -- dangling reference in a security log is worse than a retained row.
  revoked_at timestamptz,
  revoked_by text REFERENCES identities(id),

  created_at timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT mcp_api_keys_label_len_ck CHECK (char_length(label) BETWEEN 1 AND 64)
);

-- Authentication is a hash lookup (covered by the UNIQUE above). This index is
-- for the two list views: a person's own keys, and the console's MCP page.
CREATE INDEX mcp_api_keys_identity_idx ON mcp_api_keys(identity_id, created_at DESC);
