-- 0059_auth_sessions_fresh_credential: a session signed in through the Foxden portal is no proof of a fresh sign-in.
--
-- A product's step-up (amendment S4) trusts the assertion's `auth_time`, which is the Admin session's start. The
-- Foxden portal vouches from its own session and never asks for the credential again, so a session it started must
-- never be taken for one: such a session carries no `auth_time`, and a `max_age` sends its person to sign in again.
-- Every existing session was started by Google, Microsoft, a mailed link or the setup link, so the default holds.
--
-- Additive only. Never edit an applied migration.

ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS fresh_credential boolean NOT NULL DEFAULT true;
