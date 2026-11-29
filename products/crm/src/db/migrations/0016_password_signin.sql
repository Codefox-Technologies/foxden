-- 0016_password_signin: re-add local password sign-in alongside Google SSO.
--
-- 0009_google_sso dropped password_hash on the belief that Google would be
-- the only way in. It wasn't, in practice — this restores a password path as
-- a *second* option, not a replacement: every row created since 0009 is
-- Google-only and keeps password_hash NULL until someone deliberately sets
-- one from Settings (modules/auth/service.ts#setPassword). Nothing writes a
-- NULL hash on purpose either way, and verifyPassword refuses a NULL/empty
-- hash outright rather than letting argon2's own error handling decide the
-- outcome — the empty-credential bypass this guards against is exactly the
-- failure mode a nullable password column invites.
--
-- Additive and safe to re-run: IF NOT EXISTS guards the column add.

ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash text;
