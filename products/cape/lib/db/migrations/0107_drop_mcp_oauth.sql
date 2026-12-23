-- Cape, 0107: the MCP OAuth tables go. Cape's own OAuth was retired on 9 Nov 2026 and, since 9 Dec 2026, Cape speaks
-- no MCP at all: its tools are served at /api/suite/tools to the foxden gateway only, which holds the one OAuth server.
-- Nothing reads or writes either table (0086 created them, 0088 added oauth_clients.manual). Codes first: they reference clients.
DROP TABLE IF EXISTS oauth_auth_codes;
DROP TABLE IF EXISTS oauth_clients;
