-- Review M1 (round A, delivery, 5 Dec 2026): an unsigned report (a bounce mailbox's, with no signed reference) adds
-- to an address's soft run at most once for each message Growth sent that address. `unsigned_through` is when the
-- last message an unsigned report counted against was sent: the next one counts only against a message sent after it.
ALTER TABLE address_health ADD COLUMN unsigned_through timestamptz;
