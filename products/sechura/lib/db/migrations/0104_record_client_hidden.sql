-- A record kept from its client until somebody shows it.
--
-- `record_index.client_hidden`: true on a record its client isn't shown, whatever the board's rule says. A record
-- made on a client's board takes that client by itself (lib/core/records/commands.ts) and starts hidden; so do the
-- ones a board's new client is given (lib/clients/board-client.ts), and one moved there. The board's owner or a
-- manager shows one. The portal's copy and the approval gate read it (lib/portal/projection.ts,
-- lib/core/approvals/portal-gate.ts).
--
-- False for every existing record, so nothing appears or disappears for any client. A constant default: no table is
-- rewritten. The history of a change to it is an event, so the attribute joins the ones an event may name; the rows
-- there are checked by 0105, so this holds its locks for a moment only.

ALTER TABLE record_index ADD COLUMN client_hidden boolean NOT NULL DEFAULT false;

ALTER TABLE record_event_field DROP CONSTRAINT record_event_field_attr_check;
ALTER TABLE record_event_field ADD CONSTRAINT record_event_field_attr_check
  CHECK (attr IS NULL OR attr IN ('title','parent_id','board_id','client_account_id','archived_at','rank','client_hidden')) NOT VALID;
