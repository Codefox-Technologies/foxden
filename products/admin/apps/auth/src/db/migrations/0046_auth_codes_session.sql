-- 0046_auth_codes_session: which Admin session signed a person into each product.
--
-- Product owner, 13 Nov 2026: signing out of one product signs that browser out of every product, and signing in
-- once signs in everywhere. Admin already holds the one session a browser has here; what it did not record is which
-- products that session went on to sign into. Each code now carries the session that asked for it, so a sign-out
-- reads the products from the codes that session redeemed and tells each one (OpenID Connect Back-Channel Logout,
-- `src/modules/oidc/logout.ts`).
--
-- Additive only: one nullable column and its index. Codes from before this migration have no session and are never
-- read by a sign-out. No foreign key: the session row is deleted at sign-out, and this history is what is read then.
-- Never edit an applied migration; add a new file instead.

ALTER TABLE auth_codes ADD COLUMN session_id text;

CREATE INDEX auth_codes_session_idx ON auth_codes (session_id);
