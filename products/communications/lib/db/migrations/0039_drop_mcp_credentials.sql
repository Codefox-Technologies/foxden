-- 0039_drop_mcp_credentials: the product's own MCP credentials are gone. Culpeo's tool endpoint accepts only the
-- gateway's per-call suite token (9 Nov 2026), so a personal key (read_keys) and the OAuth dance that issued one
-- (oauth_auth_codes, oauth_clients) have no reader left.
DROP TABLE IF EXISTS oauth_auth_codes;
DROP TABLE IF EXISTS oauth_clients;
DROP TABLE IF EXISTS read_keys;
