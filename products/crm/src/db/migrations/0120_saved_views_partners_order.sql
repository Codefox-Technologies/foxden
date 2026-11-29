-- Saved views, second pass (Corwin, 19 Oct): the Partners and Partnership Leads
-- lists get views too, so the list CHECK widens to their page keys; and the
-- person who saved views puts them in their own order. `position` is that
-- order among one owner's views of one list; 0 (every view so far) falls back
-- to A to Z, as before.
--
-- The CHECK swap scans saved_views (a few rows) under its lock; the new column
-- has a constant default, so no rewrite. To undo on a test database: DELETE
-- the partner views, restore the five-list CHECK and DROP COLUMN position;
-- production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE saved_views DROP CONSTRAINT saved_views_list_check;
ALTER TABLE saved_views ADD CONSTRAINT saved_views_list_check
  CHECK (list IN ('leads', 'deals', 'contacts', 'companies', 'tasks', 'partnerLeads', 'partners'));

ALTER TABLE saved_views ADD COLUMN position integer NOT NULL DEFAULT 0;
