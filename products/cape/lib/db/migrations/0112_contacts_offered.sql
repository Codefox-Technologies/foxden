-- Cape, 0112: a saved person that was offered to Fennec (22 Dec 2026).
--
-- While a client is linked to Fennec the people are Fennec's. The contacts Cape saved before the link are offered to
-- Fennec when a manager presses it (`lib/fennec/offer-contacts.ts`), never by a timer, and each one then says which of
-- Fennec's contacts it is and when it was offered, so "people Fennec does not have yet" is a count and a second press
-- sends only the rest. No row is changed here, and none is removed: the saved names keep naming callers in Cape.

ALTER TABLE contacts ADD COLUMN fennec_contact_id text;
ALTER TABLE contacts ADD COLUMN fennec_offered_at timestamptz;
ALTER TABLE contacts ADD CONSTRAINT contacts_fennec_offer_whole CHECK ((fennec_contact_id IS NULL) = (fennec_offered_at IS NULL));
ALTER TABLE contacts ADD CONSTRAINT contacts_fennec_contact_bounded CHECK (fennec_contact_id IS NULL OR char_length(fennec_contact_id) <= 120);
