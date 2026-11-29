-- Cape Calls — 0082: no re-authentication for admin changes (product owner, 21 Oct 2026).
--
-- Cape alone asked an admin to confirm their password (or a Cape-owned Google sign-in) within five minutes before a
-- "protected" admin change, stamped on the session row as `sessions.reauth_at`. An admin who signs in only through
-- Codefox has no password, so could never attach a number. Like every other Codefox product, Cape now trusts the
-- signed-in session and its role (with Codefox Admin's access feed where it is configured). Nothing reads or writes the
-- stamp any more, so the column goes rather than linger.

ALTER TABLE sessions DROP COLUMN reauth_at;
