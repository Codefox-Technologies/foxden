-- 0051_identity_last_login_method: how each person last got in, so the setup link knows when it can stop.
--
-- The setup link (`src/modules/signin/setup-link.ts`) used to stop working as soon as the workspace had an Owner
-- and a way to sign in was configured. Configured is not working: an Owner who saved a mail sender with a mistyped
-- key and signed out had no way back in (end-to-end test, 13 Nov 2026, finding F36). The link now stays open until
-- somebody has signed in by a way that is set up, and nothing recorded which way a sign-in used: `last_login_at`
-- is stamped by every door, the setup link included.
--
-- One nullable text column beside `last_login_at`: 'email' (a mailed link that was used), 'google', 'entra' (the
-- provider's name, as `sso_links.provider` spells it) or 'setup_link'. NULL for everyone who last signed in before
-- this migration, which is deliberate: nothing is guessed from old rows, so on a server that holds a setup token
-- the link answers again until the next person signs in by mail, Google or Microsoft. It still signs in only the
-- one address the installer named. Never edit an applied migration; add a new file instead.

ALTER TABLE identities ADD COLUMN last_login_method text;
