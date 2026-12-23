-- The link to Fennec (lib/fennec/): linked, Growth mirrors Fennec's contacts, honours and writes back unsubscribes,
-- puts sent and clicked on each person's timeline there, and reads Fennec once more before a send. Running alone,
-- none of this is used and nothing here changes what Growth does.
--
-- Additive only. Never edit an applied migration; add a new file instead.

-- A contact Growth mirrors from Fennec: `fennec_contact_id` (from 0006) names it there, once. `fennec_record` keeps what
-- Fennec said about it that Growth shows but does not own (the address of the person in Fennec, their job title and
-- lead source, when they unsubscribed there); `fennec_seen_at` is when a read last found it, which is how a full read
-- tells the contacts Fennec no longer has.
ALTER TABLE contacts
  ADD COLUMN fennec_record jsonb,
  ADD COLUMN fennec_seen_at timestamptz;
CREATE UNIQUE INDEX contacts_fennec_contact_id_key ON contacts (fennec_contact_id) WHERE fennec_contact_id IS NOT NULL;
-- "Managed in Fennec" as a list filter and a segment's field.
CREATE INDEX contacts_managed_by_idx ON contacts (managed_by) WHERE managed_by <> 'growth';

-- The link's state, one row. Where the mirror's reads stand (`cursor`, Fennec's own position in its contacts), a full
-- read in progress (`full_cursor`, from `full_started_at`), the last time a read went to the end with an answer no
-- more than a minute behind Fennec's clock (`fresh_at`: what a send waits for), when Fennec last answered at all, and
-- the last thing that went wrong. `linked_since` is the first time the link was on: what was sent before it is never
-- put on a timeline in Fennec.
CREATE TABLE fennec_link (
  id smallint PRIMARY KEY DEFAULT 1 CONSTRAINT fennec_link_one_row CHECK (id = 1),
  linked_since timestamptz,
  cursor text,
  first_read_at timestamptz,
  full_cursor text,
  full_started_at timestamptz,
  full_done_at timestamptz,
  fresh_at timestamptz,
  answered_at timestamptz,
  horizon timestamptz,
  error text,
  error_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO fennec_link (id) VALUES (1);

-- A send waiting for Fennec: released (or due) while the link is on and Fennec has not answered lately. It stays
-- `scheduled`, due now, and tries again each minute; these say since when and why.
ALTER TABLE campaigns
  ADD COLUMN fennec_wait_since timestamptz,
  ADD COLUMN fennec_wait_reason text;

-- What has been put on Fennec's timelines: a recipient's "sent" and its first click a person made (never a mail
-- scanner's), each marked once it is reported, or passed over (a contact Fennec does not have). A mark is set only
-- after Fennec took the batch, so a worker that stops in between sends it again, and Fennec takes each event once.
ALTER TABLE campaign_recipients
  ADD COLUMN fennec_sent_at timestamptz,
  ADD COLUMN fennec_click_at timestamptz;
CREATE INDEX campaign_recipients_fennec_sent_idx ON campaign_recipients (sent_at, campaign_id, contact_id)
  WHERE fennec_sent_at IS NULL AND sent_at IS NOT NULL;
CREATE INDEX campaign_recipients_fennec_click_idx ON campaign_recipients (first_clicked_at, campaign_id, contact_id)
  WHERE fennec_click_at IS NULL AND clicks > auto_clicks;

-- What Fennec has been told: an address that left everything from a reader's own link, marked a message as spam, or
-- hard-bounced (a do-not-mail row of reason unsubscribed from the contact, or complained or bounced from the mail
-- service) is written back to Fennec's unsubscribe, and marked once Fennec answered. A failed write-back is tried again
-- until it lands; the reader's unsubscribe stood from the first moment either way.
ALTER TABLE suppressions ADD COLUMN fennec_told_at timestamptz;
CREATE INDEX suppressions_fennec_untold_idx ON suppressions (created_at)
  WHERE fennec_told_at IS NULL AND removed_at IS NULL AND reason IN ('unsubscribed', 'complained', 'bounced');
