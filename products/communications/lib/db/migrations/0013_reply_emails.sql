-- Reply notifications by email. A visitor who leaves an address is emailed when
-- a public reply sits unseen, with a signed link back into the conversation.
-- email_notified_through is the created_at of the newest reply already emailed
-- (the next email covers only what is newer); email_notified_at spaces emails
-- out so a burst of replies becomes one message. Claimed before sending, so a
-- crash mid-send loses one notification rather than sending it twice.
alter table contacts add column email_notifications boolean not null default true;
alter table conversations add column email_notified_through timestamptz;
alter table conversations add column email_notified_at timestamptz;
-- Replies written before this migration are treated as already emailed, so
-- deploying it never mails anyone about an old conversation.
update conversations set email_notified_through = now();
