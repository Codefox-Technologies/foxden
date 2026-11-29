-- One-click unsubscribe + the plain-text half of every outbound email.
--
-- Two gaps this closes, both on the same send path:
--
--  1. `email_templates.body_text` has existed since the messaging schema
--     landed and was never read — `queueTemplateEmail` rendered only
--     `body_html`, and `email_messages` had nowhere to put a text part. So
--     every mail this CRM has ever sent was HTML-only: a spam-score penalty
--     and unreadable in a text client. The column below is where the
--     rendered text part lands; nullable because templates may still leave
--     `body_text` unset, in which case the send falls back to HTML-only as
--     it does today.
--
--  2. Nothing in this repo emitted a `List-Unsubscribe` header, and there
--     was no field to record an opt-out against. These are templated
--     sequences to prospects, not transactional mail, so the bulk-sender
--     rules apply. `contacts.email_unsubscribed_at` is the email counterpart
--     of the existing `do_not_call` hard flag: durable, honoured before a
--     message is ever queued, and settable by the recipient without an
--     account.
--
-- Additive only, no backfill: a NULL means "never unsubscribed", which is
-- the correct starting state for every existing contact.

ALTER TABLE email_messages
  ADD COLUMN body_text text;

ALTER TABLE contacts
  ADD COLUMN email_unsubscribed_at timestamptz;

-- Partial index: the send path filters on "not unsubscribed", and the set of
-- unsubscribed contacts stays small relative to the table.
CREATE INDEX contacts_email_unsubscribed_idx
  ON contacts(email_unsubscribed_at)
  WHERE email_unsubscribed_at IS NOT NULL;
