-- 0036_session_codefox_sid: which browser's suite session each Codefox sign-in belongs to.
--
-- Product owner, 13 Nov 2026: signing out of one Codefox product signs that browser out of every product. Admin
-- names the browser's session (`sid`) in each sign-in, and again in the logout token it sends when that browser
-- signs out anywhere. Culpeo keeps it here, revokes the sessions carrying it on Admin's back channel
-- (`/api/auth/codefox/backchannel-logout`), and hands it to Admin's end-session on its own sign-out.
--
-- Additive: one nullable column and a partial index. Sessions from before, and every password sign-in, carry
-- none and are never touched by a suite sign-out.
alter table staff_sessions add column if not exists codefox_sid text;

create index if not exists staff_sessions_codefox_sid_idx on staff_sessions (codefox_sid) where codefox_sid is not null;
