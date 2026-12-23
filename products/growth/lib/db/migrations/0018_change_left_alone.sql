-- A subscribe to everyone a filter matches leaves alone a reader who unsubscribed themselves and a contact waiting to
-- confirm a sign-up by email (lib/audience/consent.ts, changeSubscriptions): a job working through them counts each, so
-- the Contacts page and the bell say how many were left and why.

ALTER TABLE contact_changes
  ADD COLUMN left_their_own integer NOT NULL DEFAULT 0,
  ADD COLUMN left_confirming integer NOT NULL DEFAULT 0;
