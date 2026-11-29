-- 0088_oauth_manual_clients: `oauth_clients.manual`, the flag every other suite product's OAuth table carries
-- (Corsac 0024, Pampas 0014, Fennec 0087, Admin 0022, Pulse), so the six-method store is one shared adapter
-- (`packages/shared/src/mcp/oauth-drizzle.ts`) over one table shape (`tests/mcp-oauth-schema-parity.test.ts`).
--
--   manual  boolean NOT NULL DEFAULT false  -- true for a client an operator created by hand. Cape has no such
--                                              page yet, so nothing sets it; every existing row was written by DCR
--                                              or a Client ID Metadata Document and stays false.
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false;
