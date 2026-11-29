-- 0034_library_rooms: a Vulpes Library room may show a Corsac signed document by reference.
--
-- Library phase 4 (rooms by reference, `@codefox/shared/contracts/library-corsac.ts`): a room shows one of this
-- organisation's completed documents without copying it, and Corsac decides at every view, over Library's signed
-- door on /api/suite/library, whether that visitor may have it. Three things are kept for that:
--
--   instance_settings.library_room_delivery  "Signed documents in Vulpes rooms go to", an admin's choice:
--       'recipients'    the visitor's verified address is one of the document's own recipients. The default, so a
--                       signed NDA is never shown in another client's room.
--       'any_verified'  any visitor whose address a code proved in the room.
--       'never'         no room is ever handed one.
--
--   library_file_grants   what an allow hands Library: a grant on /api/suite/library/files/<document id>, good for
--                         one fetch of one sealed revision within a short window. Only the grant's SHA-256 is kept,
--                         as with every other token here; the grant itself lives in the answer and nowhere else.
--
--   library_door_messages each door message's id, so the same signed message is answered once. Kept a little
--                         longer than the signature's 300 s window, after which the timestamp refuses it anyway.
ALTER TABLE instance_settings
  ADD COLUMN library_room_delivery text NOT NULL DEFAULT 'recipients'
  CHECK (library_room_delivery IN ('recipients', 'any_verified', 'never'));

CREATE TABLE library_file_grants (
  id           text PRIMARY KEY,
  token_hash   text NOT NULL UNIQUE,
  document_id  text NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  artifact_id  text NOT NULL REFERENCES artifact_revisions(id) ON DELETE CASCADE,
  expires_at   timestamptz NOT NULL,
  used_at      timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX library_file_grants_expires_idx ON library_file_grants (expires_at);

CREATE TABLE library_door_messages (
  id           text PRIMARY KEY,
  received_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX library_door_messages_received_idx ON library_door_messages (received_at);
