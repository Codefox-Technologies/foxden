-- Lane PAR-REMIND (gaps-spec §16): a person's own reminders on a record.
--
-- "Remind me" on the item card (in 1 hour, tomorrow 09:00, next Monday, or a date and time, with an
-- optional note). At the time, an inbox entry appears with the note and a link; if the record is
-- closed by then, the entry says so. A reminder is its owner's alone: nobody else (an admin
-- included) lists it, sees it on the card, in the activity or in a live frame, and it is never in
-- the workspace file or a template, like a preference. If the owner can no longer read the record
-- when it comes due, it is dropped silently (`dropped`), the inbox's own rule.
--
-- `reminder.closed`: whether the record was closed (archived, or its main status done or cancelled)
-- at the moment it fired; the inbox entry says so. NULL until it fires.
--
-- `notification.reminder_id`: the reminder an inbox entry tells of. A `reminder` entry always has
-- one; an `automation` entry has one when a due-date alert and a reminder on the same record at
-- the same time were merged into one entry. One entry per reminder.
--
-- `notification.sort_key`: where an entry sits in the inbox when that isn't its anchoring event. An
-- entry is anchored on one of its record's events (the inbox orders by it); a reminder is anchored
-- on the record's latest event, which may be weeks old, so it carries the position an event
-- happening as it fired would have taken (the newest record_event id then). NULL for everything
-- written before, which keeps ordering by its event, as today.
--
-- The partial unique index on (recipient_id, event_id) now leaves reminder entries out: a reminder
-- anchored on the same latest event as, say, a mention of the same person is a second entry, not a
-- duplicate. notify.ts's ON CONFLICT names the same predicate.
--
-- Cost: one new, empty table; two nullable columns on notification (catalogue only); the kind check
-- is re-validated (a scan of notification) and the event index rebuilt, both linear in the
-- notification table and well under a second at 100k rows.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

CREATE TABLE reminder (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  owner_id      uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  remind_at     timestamptz NOT NULL,
  note          text CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 500),
  state         text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','fired','dropped','cancelled')),
  closed        boolean,
  fired_at      timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reminder_fired_shape CHECK ((state = 'fired') = (fired_at IS NOT NULL))
);
CREATE INDEX reminder_owner_idx ON reminder (owner_id, record_id, remind_at) WHERE state = 'pending';
CREATE INDEX reminder_record_idx ON reminder (record_id);
ALTER TABLE reminder ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON reminder TO wl_app USING (true) WITH CHECK (true);

ALTER TABLE notification ADD COLUMN reminder_id uuid REFERENCES reminder(id) ON DELETE CASCADE;
ALTER TABLE notification ADD COLUMN sort_key bigint;
ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('mention','assigned','comment_on_followed','stage_changed_on_followed','automation','approval','reply','reminder'));
ALTER TABLE notification ADD CONSTRAINT notification_reminder_shape
  CHECK (kind <> 'reminder' OR (reminder_id IS NOT NULL AND actor_id IS NOT NULL));
CREATE UNIQUE INDEX notification_reminder_uq ON notification (reminder_id) WHERE reminder_id IS NOT NULL;
DROP INDEX notification_event_uq;
CREATE UNIQUE INDEX notification_event_uq ON notification (recipient_id, event_id) WHERE effect_id IS NULL AND approval_ref IS NULL AND reminder_id IS NULL;
