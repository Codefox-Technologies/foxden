-- The MCP OAuth server is gone: the foxden gateway is the only MCP door, and a product's tool endpoint takes only its
-- 60-second suite token. Nothing reads or writes these two tables any more (a csk_ API key stays a REST credential).
DROP TABLE IF EXISTS oauth_auth_codes;
DROP TABLE IF EXISTS oauth_clients;
