-- An off switch for the new-lead alerts, per person (Anselm, 21 Oct). The team
-- switch is the `new_lead_alerts` workspace setting; this is each person's own,
-- set from the alert itself or Settings, Your account, or set_my_alerts.
--
-- true for everyone, so nobody stops hearing about leads with the deploy.
-- ADD COLUMN with a constant default is a catalogue change on Postgres 11+,
-- no rewrite. To undo on a test database: ALTER TABLE users DROP COLUMN
-- new_lead_alerts; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE users ADD COLUMN new_lead_alerts boolean NOT NULL DEFAULT true;
