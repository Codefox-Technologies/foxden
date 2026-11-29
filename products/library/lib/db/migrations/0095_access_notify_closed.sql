-- Library, 0095: archiving, deleting and restoring a space is announced on `library_access`, as 0014 announces every
-- other change to who may read or edit a page (lib/collab/page-token.ts, collab/room.ts). Additive: one trigger.
--
-- 0014's trigger on spaces fires for `visibility` and `kind` only, and 0094 added two more facts the decision reads
-- (`liveRight`: nobody opens a deleted space's pages, and nobody edits an archived one's). Without this, someone with a
-- page open when its space was archived or deleted kept their connection, and their edit right, until the tab closed.
-- With it the collab service decides again for every open connection of the organisation at commit: an editor of an
-- archived space is closed and comes back read only, everyone on a deleted space's page is closed, and a restore lets
-- them back in.
CREATE TRIGGER spaces_closed_access_trg AFTER UPDATE OF archived_at, deleted_at ON spaces
  FOR EACH ROW WHEN (ROW(OLD.archived_at, OLD.deleted_at) IS DISTINCT FROM ROW(NEW.archived_at, NEW.deleted_at))
  EXECUTE FUNCTION library_access_changed();
