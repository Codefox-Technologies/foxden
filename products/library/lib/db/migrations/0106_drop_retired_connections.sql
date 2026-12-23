-- Library, 0106: the tables of Library's own AI connection go. Since the suite's `foxden` gateway became the one
-- way in, a person's `lbk_` keys and the OAuth grant (0007, 0047, 0072) are not minted, read to authenticate or
-- written by anything: the gateway's per-call token is the only credential. They hold no rows on any install
-- this was checked on, and no version names a key as its session, so nothing is carried over.
--
-- `oauth_auth_codes` goes first: it references `oauth_clients`.

DROP TABLE IF EXISTS oauth_auth_codes;
DROP TABLE IF EXISTS oauth_clients;
DROP TABLE IF EXISTS mcp_keys;
