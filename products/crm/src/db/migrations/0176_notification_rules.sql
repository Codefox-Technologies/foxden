-- Who is told what is a rule the team edits (the configuration plan of 22 Oct,
-- Day 4 PR 4: INT-01, PART-14, PROC-17, PROC-12). Each automatic behaviour that
-- tells somebody, or moves a record on its own, is one row: the event, who
-- hears (everyone, the record's owner, the admins, or nobody), how (push; email
-- is reserved for the email port), whether it is on at all, and for the
-- missed-call rescue its two numbers. A bell or a switch where each behaviour
-- shows edits its row, and so do list_notification_rules / set_notification_rule.
--
-- The rows are what every instance does today, so nothing changes with the
-- deploy, and they are the product's own defaults, so a fresh install gets the
-- same (no brand guard, Decision 10):
-- - new_lead, repeat_enquiry, referral: a lead arriving, a repeat enquiry folded
--   onto an open lead, a partner's referral. Everyone hears, unless the team's
--   new_lead_alerts switch is off, which these three rows now hold. Each
--   person's own switch (users.new_lead_alerts, migration 0134) still applies.
-- - partner_lead: a new partnership lead, to whom partner_lead_alerts names
--   (migration 0147), or the admins where it was never set.
-- - missed_call: the missed-call rescue, a task and a pop-up to everyone, a
--   repeat caller counted over 7 days and escalated at the 2nd attempt
--   (modules/calls/repeat-callers.ts held both as constants).
-- - outreach_move: a call, an email or a LinkedIn message moving a lead on its
--   own (modules/leads/outreach.ts). A switch: it tells nobody.
--
-- new_lead_alerts and partner_lead_alerts stay settings by name: a read gives
-- the rows' answer and a write writes the rows (modules/settings/registry.ts),
-- and their stored rows stay for one release so rolling the image back finds
-- them. A new table takes no lock on an existing one. To undo on a test
-- database: DROP TABLE notification_rules; production rolls back the image.
SET LOCAL lock_timeout = '5s';

CREATE TABLE notification_rules (
  event text PRIMARY KEY CHECK (event IN ('new_lead', 'repeat_enquiry', 'referral', 'partner_lead', 'missed_call', 'outreach_move')),
  audience text NOT NULL CHECK (audience IN ('everyone', 'owner', 'admins', 'nobody')),
  channel text NOT NULL DEFAULT 'push' CHECK (channel IN ('push', 'email')),
  enabled boolean NOT NULL DEFAULT true,
  -- The missed-call rescue's window and escalation; {} for the rest.
  params jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users (id) ON DELETE SET NULL
);

WITH alerts AS (
  SELECT
    coalesce((SELECT value FROM app_settings WHERE key = 'new_lead_alerts'), 'true') <> 'false' AS on_,
    coalesce(nullif((SELECT value FROM app_settings WHERE key = 'partner_lead_alerts'), ''), 'admins') AS partners
)
INSERT INTO notification_rules (event, audience, enabled, params)
SELECT v.event, v.audience, v.enabled, v.params::jsonb
FROM alerts, LATERAL (VALUES
  ('new_lead', 'everyone', alerts.on_, '{}'),
  ('repeat_enquiry', 'everyone', alerts.on_, '{}'),
  ('referral', 'everyone', alerts.on_, '{}'),
  ('partner_lead', CASE WHEN alerts.partners IN ('everyone', 'admins', 'nobody') THEN alerts.partners ELSE 'admins' END, true, '{}'),
  ('missed_call', 'everyone', true, '{"windowDays": 7, "escalateAt": 2}'),
  ('outreach_move', 'nobody', true, '{}')
) AS v(event, audience, enabled, params)
ON CONFLICT (event) DO NOTHING;
