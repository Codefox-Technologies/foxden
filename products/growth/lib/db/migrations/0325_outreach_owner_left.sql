-- Outreach (round B, B6, the mail lane's review fixes, 7 Dec 2026): a mailbox pauses itself with `owner_left` when the
-- person it sends for can no longer use Growth (their access ended in Admin), so no mail goes out in a departed person's
-- name; a manager gives the mailbox's people to another mailbox or removes it.
ALTER TABLE outreach_mailboxes DROP CONSTRAINT outreach_mailboxes_paused_reason_check;
ALTER TABLE outreach_mailboxes
  ADD CONSTRAINT outreach_mailboxes_paused_reason_check CHECK (paused_reason IN ('blocked', 'bounces', 'domain', 'connection', 'person', 'owner_left'));
