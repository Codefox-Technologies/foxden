-- Library, 0104: the suite events Library sends (product owner, 20 Nov 2026). Until now Library only heard other
-- products' events (suite_event_inbox, the brain's moments); from this release it says four of its own, as Fennec,
-- Arctic, Corsac and Cape do (packages/shared/src/contracts/suite-events.ts, the catalogue):
--
--   library.version.signed_off     a person put a version in front of someone outside, or named it on screen
--   library.room.opened            someone outside opened a room (the first time, then at most once a day each)
--   library.share.opened           a page shared by email or link was opened outside (the same)
--   library.room.question_asked    someone outside asked a question in a room
--
-- Each is written here in the transaction of the act (lib/suite-events/emit.ts), only while Codefox Admin is
-- connected, and the delivery lane posts what is waiting to Admin's /api/events every few seconds
-- (lib/suite-events/producer.ts), which passes it to the destinations an Owner set under Assistants, Events. Ids and a
-- few facts only, never a name, an address or a page's words. Additive: one new table and its index; no row
-- elsewhere is read or written. A posted row is kept a day, then removed.

CREATE TABLE suite_event_outbox (
  id          text PRIMARY KEY,
  event       jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  posted_at   timestamptz,
  attempts    integer NOT NULL DEFAULT 0,
  last_error  text
);

CREATE INDEX suite_event_outbox_pending_idx ON suite_event_outbox (created_at) WHERE posted_at IS NULL;
