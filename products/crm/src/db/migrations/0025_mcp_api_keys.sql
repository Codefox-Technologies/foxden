-- Per-user API keys for the Fennec MCP HTTP server (`npm run mcp:http`). Each
-- teammate generates their own key in Settings → MCP access; the raw key is shown
-- once and only its HMAC hash (token_hash, keyed by APP_SECRET) is stored, so a
-- DB dump never yields a usable key. `prefix` is the first chars of the raw key,
-- kept only so the owner can tell their keys apart in the list. Authenticating a
-- request resolves the key to its user, who becomes the actor for any writes
-- (per-user attribution). Revoking sets revoked_at (kept for history, not
-- deleted). Deleting the user cascades their keys.
CREATE TABLE IF NOT EXISTS mcp_api_keys (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  label text NOT NULL,
  prefix text NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS mcp_api_keys_user_idx ON mcp_api_keys (user_id);
