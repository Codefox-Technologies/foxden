-- Library, 0028: the old data room moved in (WS13; products/library/docs/data-room.md). The old room at
-- its own address (a separate service) kept its links, visits and reads in SQLite; the importer
-- (lib/import/data-room.ts) carries them into rooms, invitees, visits and the room log, and these two
-- tables are its record of having done so. Self-contained: it references organisations, users and rooms.
-- (The plan's 0027 is the Fennec deal rooms'.)
--
-- 1. **`data_room_imports`.** One row per old service an organisation imported (`source`, the import
--    map's name for it): who ran it, when first and last, the last run's report (counts, never a token),
--    and the SHA-256 of the old service's admin token, so the old service's admin page `/r/_admin/<token>`
--    leads to the rooms list behind sign-in (proxy.ts). The token itself is never kept.
-- 2. **`data_room_ledger`.** One row per row of the old database that was read: its table and key, where
--    it went (the room, and the table and key of the row it became, or none: the outbox has nowhere to
--    go), and in `detail` what the old row said that Library has no column for: an invitee's Fennec
--    deal, a visit's Fennec state and the id of the note the old room wrote, the document and section an
--    old read was filed under (an old slug keeps its name here, whatever item it now counts towards), and
--    each outbox message with what became of it ("not sent, room moved" for the one still waiting). A
--    rerun reads the ledger first, so nothing is imported twice, and a visit past a room's retention is
--    not brought back.

CREATE TABLE data_room_imports (
  organisation_id   text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  source            text NOT NULL CHECK (source ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  admin_token_hash  text CHECK (admin_token_hash ~ '^[0-9a-f]{64}$'),
  imported_by       text NOT NULL,
  first_at          timestamptz NOT NULL DEFAULT now(),
  last_at           timestamptz NOT NULL DEFAULT now(),
  last_report       jsonb,
  PRIMARY KEY (organisation_id, source),
  FOREIGN KEY (organisation_id, imported_by) REFERENCES users (organisation_id, id)
);
CREATE INDEX data_room_imports_admin_idx ON data_room_imports (admin_token_hash) WHERE admin_token_hash IS NOT NULL;

CREATE TABLE data_room_ledger (
  organisation_id   text NOT NULL,
  source            text NOT NULL,
  old_table         text NOT NULL CHECK (old_table IN ('room','invitee','session','doc_read','section_read','event','question','outbox')),
  old_key           text NOT NULL CHECK (length(old_key) BETWEEN 1 AND 400),
  room_id           text,
  new_table         text CHECK (new_table IN ('rooms','invitees','visits','visit_items','visit_pages','room_events','room_questions')),
  new_key           text CHECK (length(new_key) BETWEEN 1 AND 400),
  detail            jsonb,
  imported_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, source, old_table, old_key),
  FOREIGN KEY (organisation_id, source) REFERENCES data_room_imports (organisation_id, source) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  CONSTRAINT data_room_ledger_new_whole CHECK ((new_table IS NULL) = (new_key IS NULL))
);
CREATE INDEX data_room_ledger_room_idx ON data_room_ledger (room_id) WHERE room_id IS NOT NULL;
