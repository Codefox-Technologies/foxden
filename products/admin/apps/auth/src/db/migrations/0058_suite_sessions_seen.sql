-- 0058_suite_sessions_seen: "at the screen" means seen at the screen lately, by Admin itself.
--
-- A requester that reads as a person (Growth's studio) names the person's suite session (`sid`) as their presence.
-- Until now Admin took it for a product session's whole life, 30 days from the sign-in, and the requester keeps that
-- `sid` in its own database: its database and its feed secret together could read as anyone who signed in to it that
-- month (the studio review's second finding 5). A session is now presence only within 15 minutes of activity Admin
-- itself records for it: the sign-in, or a request from that browser carrying the person's Admin session (every
-- product's bell reads the suite inbox from the browser every 30 seconds while the tab is open and showing).
--
-- `suite_sessions_seen`: the last time Admin saw each browser suite id (`sid`, a digest of the browser's own cookie)
-- with the person signed in to Admin. Never more than one row per browser; ended with the suite session, and swept a
-- day after it was last seen.
--
-- Additive only. Never edit an applied migration.

CREATE TABLE IF NOT EXISTS suite_sessions_seen (
  sid text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  seen_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS suite_sessions_seen_at_idx ON suite_sessions_seen (seen_at);
