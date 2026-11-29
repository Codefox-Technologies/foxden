-- 0047_auth_codes_sid: the browser, not Admin's session, is what a suite sign-out follows.
--
-- 0046 recorded on each code the Admin session that asked for it. Admin's session lives 12 hours and a product
-- session 30 days, so a sign-out followed by Admin's session missed every product signed into before it last
-- expired (review of #3008). A browser now gets a random, long-lived `codefox_browser` cookie; its keyed digest is
-- the browser's suite id, `sid`, carried in every assertion and recorded here on each code, so a sign-out in that
-- browser reads every product it signed into, however old (`src/modules/oidc/logout.ts`).
--
-- `session_id` was read by nothing but the sign-out this replaces, for the few hours 0046 was on main, so it goes:
-- a code that carries one and no `sid` is simply never reached by a sign-out, which is what its product session
-- (minted before this, with the old `sid`) gets either way until it expires. Never edit an applied migration; add a
-- new file instead.

DROP INDEX IF EXISTS auth_codes_session_idx;

ALTER TABLE auth_codes DROP COLUMN IF EXISTS session_id;

ALTER TABLE auth_codes ADD COLUMN sid text;

CREATE INDEX auth_codes_sid_idx ON auth_codes (sid);
