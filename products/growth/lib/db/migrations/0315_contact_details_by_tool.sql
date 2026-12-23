-- When a tool last wrote what an ad audience sends about a contact (lib/paid/held.ts): their address, or a first or
-- last name. Null when no tool has, or a person edited those fields since. `changed_by_tool` says only who changed the
-- contact last, and any later act by a person clears it (a bulk tag on the screen, a topic change on the preferences
-- page); this mark stays until a person edits the same fields, so a tool's new address waits for a person's Let them
-- in whatever else happens to the contact. A Let them in is per audience: it is compared with this time, not cleared.
ALTER TABLE contacts ADD COLUMN details_by_tool_at timestamptz;
