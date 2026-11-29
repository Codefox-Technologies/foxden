-- Fennec, 0222: which browser's suite session each Codefox sign-in belongs to.
--
-- Product owner, 13 Nov 2026: signing out of one Codefox product signs that browser out of every product. Admin
-- names the browser's session (`sid`) in each sign-in, and again in the logout token it sends when that browser
-- signs out anywhere. Fennec keeps it here, deletes the sessions carrying it on Admin's back channel
-- (`/api/auth/codefox/backchannel-logout`), and hands it to Admin's end-session on its own sign-out.
--
-- Additive: one nullable column and a partial index. Sessions from before, and every password, Google or
-- Microsoft sign-in, carry none and are never touched by a suite sign-out.

ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS codefox_sid text;

CREATE INDEX IF NOT EXISTS auth_sessions_codefox_sid_idx ON auth_sessions (codefox_sid) WHERE codefox_sid IS NOT NULL;
