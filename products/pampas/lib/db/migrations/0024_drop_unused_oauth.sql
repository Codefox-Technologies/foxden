-- Pampas, 0024: the OAuth tables of the retired per-product MCP door go.
--
-- 0013 and 0014 made Pampas its own OAuth authorization server for a connector pointed at it. Since 9 Nov 2026 the
-- `foxden` gateway in Admin is the only server a person connects to, and since 9 Dec 2026 Pampas speaks no MCP at all:
-- its tool endpoint answers only the gateway's signed token. Nothing reads or writes these two tables any more. The
-- `pfk_` REST keys in api_keys are untouched.
drop table if exists oauth_auth_codes;
drop table if exists oauth_clients;
