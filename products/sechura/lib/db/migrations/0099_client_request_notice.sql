-- A client's request is its own kind of notice: it was created with nobody told. Only the kind
-- check changes; it is re-validated, a scan of notification.
ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('mention','assigned','comment_on_followed','stage_changed_on_followed','automation','approval','reply','reminder','request'));
