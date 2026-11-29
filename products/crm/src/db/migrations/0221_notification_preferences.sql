-- What each person wants to hear about, per topic (modules/notifications/preferences.ts: leads, deals, tasks,
-- partners, acquisition, attention). Each topic can be switched off in the bell and emailed at once or not at all,
-- from the bell's notification settings. Admin's rules (notification_rules) still decide who a notice is for; this
-- only narrows it for the person.
--
-- One row per (person, topic) they have changed. A topic with no row is its default (in the bell, not emailed), so
-- nobody's bell changes and nobody gets new mail on deploy, and a new topic needs no backfill.
--
--   notification_preferences.inbox       false: the topic no longer writes a bell row for this person
--   notification_preferences.email_when  'now' (a short email per notice) or 'off'
--
-- users.new_lead_alerts is deliberately not folded in: it silences the push to a person's devices as well as the
-- bell, which this table's in-app switch does not.
CREATE TABLE IF NOT EXISTS notification_preferences (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic text NOT NULL,
  inbox boolean NOT NULL DEFAULT true,
  email_when text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, topic)
);
