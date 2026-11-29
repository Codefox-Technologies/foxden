-- Library, 0015: Codefox Admin's access feed, folded, is kept here rather than in one process's memory
-- (lib/access/store.ts). Admin's decision about a person (a grant revoked, a person switched off) was
-- held by the app alone: the app refused their requests while their open collab sockets stayed live,
-- because the collab service could not see it. Every process now reads the one fold, and every change
-- to it is announced on `library_access`, as 0014's triggers announce rights, visibility and
-- membership, so the collab service decides again for every open connection (collab/room.ts).
--
-- One row per Admin origin (`CODEFOX_AUTH_ORIGIN`): its cursor and entries mean nothing to another
-- Admin, so pairing with a different one starts its fold from the beginning. `entries` is the shared
-- fold's `AccessChangeEntry[]` (packages/shared/src/contracts/revocations.ts), merged under the row
-- lock so two processes polling at once never lose each other's entries; `version` moves with every
-- change, so a reader re-reads the entries only when they changed.
--
-- A change can move anyone's decision (the first fold turns "no fact yet" into a decision for every
-- person), so it is announced to every organisation; changes are rare, and a room re-decides only for
-- the connections it holds.
CREATE TABLE access_feed (
  origin text PRIMARY KEY,
  cursor text NOT NULL,
  entries jsonb NOT NULL DEFAULT '[]'::jsonb,
  version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION library_access_feed_changed() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('library_access', o.id) FROM organisations o;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER access_feed_access_trg AFTER UPDATE ON access_feed
  FOR EACH ROW WHEN (OLD.version IS DISTINCT FROM NEW.version)
  EXECUTE FUNCTION library_access_feed_changed();
