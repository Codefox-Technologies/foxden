-- Library, 0014: every change to who may read or edit a page is announced, so the collab service can
-- close an open connection that lost its page, or its edit right (lib/collab/page-token.ts, collab/room.ts).
-- A socket is let in by a token and then stays open; without this, a person removed from a space, a
-- space made private, a deactivated account or a page moved away kept streaming (and typing) for as
-- long as the tab stayed open.
--
-- What the decision reads (`liveRight`: `readableSpace`, `spaceRightFor`, `canEditLive`) is a member's
-- row, a space's visibility and kind, a person's role and deactivation, and a page's space and trash.
-- A trigger on each announces a change on `library_access` with the organisation's id, at commit
-- (never for a rolled back one), and Postgres folds a transaction's identical notices into one, so a
-- bulk change is one notice. A new member row only ever grants, so it is not announced.
CREATE FUNCTION library_access_changed() RETURNS trigger AS $$
BEGIN
  PERFORM pg_notify('library_access', CASE WHEN TG_OP = 'DELETE' THEN OLD.organisation_id ELSE NEW.organisation_id END);
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER space_members_access_trg AFTER UPDATE OR DELETE ON space_members
  FOR EACH ROW EXECUTE FUNCTION library_access_changed();
CREATE TRIGGER spaces_access_trg AFTER UPDATE OF visibility, kind ON spaces
  FOR EACH ROW WHEN (OLD.visibility IS DISTINCT FROM NEW.visibility OR OLD.kind IS DISTINCT FROM NEW.kind)
  EXECUTE FUNCTION library_access_changed();
CREATE TRIGGER spaces_removed_access_trg AFTER DELETE ON spaces
  FOR EACH ROW EXECUTE FUNCTION library_access_changed();
CREATE TRIGGER users_access_trg AFTER UPDATE OF role, kind, deactivated_at ON users
  FOR EACH ROW WHEN (ROW(OLD.role, OLD.kind, OLD.deactivated_at) IS DISTINCT FROM ROW(NEW.role, NEW.kind, NEW.deactivated_at))
  EXECUTE FUNCTION library_access_changed();
CREATE TRIGGER pages_access_trg AFTER UPDATE OF space_id, trashed_at ON pages
  FOR EACH ROW WHEN (ROW(OLD.space_id, OLD.trashed_at) IS DISTINCT FROM ROW(NEW.space_id, NEW.trashed_at))
  EXECUTE FUNCTION library_access_changed();
CREATE TRIGGER pages_removed_access_trg AFTER DELETE ON pages
  FOR EACH ROW EXECUTE FUNCTION library_access_changed();
