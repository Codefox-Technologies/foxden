-- Cape Calls, 0093: four more things the bell tells a person (lib/notifications/notify.ts).
--
--   'list_ready'     a call list she uploaded finished its check and can be called (subject: the list's id)
--   'list_failed'    a call list she uploaded could not be imported (subject: the list's id; detail: why, in words)
--   'power_paused'   her power run paused itself for a reason not about her (subject: the reason)
--   'taken_offline'  a lead took her offline (subject: the lead; actor_name: the lead's name; detail: the lead's reason)
--
-- Only the `kind` CHECK changes: every kind 0090 allowed is allowed again, so no existing row is touched.
ALTER TABLE notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_kind_check CHECK (kind IN ('voicemail', 'missed', 'callback_due', 'team_callback_due',
  'callback_given', 'alert', 'list_ready', 'list_failed', 'power_paused', 'taken_offline'));
