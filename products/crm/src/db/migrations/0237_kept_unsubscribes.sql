-- Fennec, 0237: a no to email that outlives the person's record.
--
-- `contacts.email_unsubscribed_at` goes when the contact is deleted, so adding the same address again made it mailable.
-- The no is kept here until somebody with that address is added, who then starts unsubscribed and takes the row with
-- them; or until the product that asked for it takes it back. `code` is a keyed hash of the address (APP_SECRET): it is
-- looked up and never read out, so the address itself, the name and the company are not kept.
CREATE TABLE kept_unsubscribes (
  code text PRIMARY KEY,
  unsubscribed_at timestamptz NOT NULL,
  -- The person used Fennec's own unsubscribe link.
  link boolean NOT NULL,
  -- What each product asked, oldest first: { by, reason, at, again, other }. `again`: it did not set the flag. `other`:
  -- it was for another address the person had, so taking it back does not lift this one.
  asked jsonb NOT NULL DEFAULT '[]'
);
