-- 0021_mcp_suite_keys: the `codefox` suite MCP gateway (POST /api/suite/mcp)
-- authenticates with its own kind of key, `cfs_`, kept in the same table as the
-- console's `cfa_` keys so both are listed and revoked in one place.
--
-- `resource` says which endpoint a key opens, and it is checked on every
-- request beside the prefix: a `cfa_` key never opens the gateway and a `cfs_`
-- key never opens the console's /api/mcp. The raw key's prefix is inside the
-- hashed string too, so the two could not collide even without the column —
-- the column is what makes the refusal a WHERE clause rather than a habit.
--
-- Every existing row is a console key, so the default is 'admin'.
--
-- Never edit an applied migration; add a new file instead.

ALTER TABLE mcp_api_keys
  ADD COLUMN resource text NOT NULL DEFAULT 'admin',
  ADD CONSTRAINT mcp_api_keys_resource_ck CHECK (resource IN ('admin', 'suite'));
