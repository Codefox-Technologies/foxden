-- Library, 0089: which browser's suite session each Codefox sign-in belongs to.
--
-- Product owner, 13 Nov 2026: signing out of one Codefox product signs that browser out of every product. Admin
-- names the browser's session (`sid`) in each sign-in, and again in the logout token it sends when that browser
-- signs out anywhere; the sign-in kit keeps it here and deletes the sessions carrying it
-- (`packages/shared/src/auth/product-auth.ts`, `backchannelLogout`).
--
-- Additive: one nullable column and a partial index. Sessions from before, and every password sign-in, carry
-- none and are never touched by a suite sign-out.

ALTER TABLE sessions ADD COLUMN codefox_sid text;

CREATE INDEX sessions_codefox_sid_idx ON sessions (codefox_sid) WHERE codefox_sid IS NOT NULL;
