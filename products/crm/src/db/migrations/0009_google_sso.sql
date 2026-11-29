-- Google SSO replaces password + invitation auth.
--
-- Sign-in is now a single Google consent that both authenticates the user and
-- stores the Gmail/Calendar grant, so there is nothing left to hash and no
-- invitation to accept: any verified account on an allowed Workspace domain
-- provisions itself on first sign-in.
--
-- Safe to run: user_invitations was empty and password_hash is unused once
-- the SSO routes ship. Existing users keep their id, email, role and sessions.

ALTER TABLE users DROP COLUMN password_hash;

DROP TABLE user_invitations;
