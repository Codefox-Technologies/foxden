-- A mirrored contact Fennec no longer has (lib/fennec/mirror.ts). What Growth hears from Fennec cannot tell an erase
-- from an address taken away or a contact deleted with its last lead, so Growth never erases on its own: it archives the
-- contact, its words are no longer quoted, the managers are told, and from then a person who can manage Growth may erase
-- what Growth holds about them here (lib/audience/contacts.ts), the one case a mirrored contact is erased in Growth.
-- Found in Fennec again, it is cleared.
ALTER TABLE contacts ADD COLUMN fennec_gone_at timestamptz;
