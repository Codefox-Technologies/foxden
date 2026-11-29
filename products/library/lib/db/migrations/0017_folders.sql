-- Library, 0017: a folder made to hold pages (docs/2026-10-30-library-design.md §7.1, §8, §22).
--
-- A folder is a doc with no text of its own that holds pages (`isFolder`, lib/pages/folder.ts, the one
-- definition the page list, home, search and the page view all read). That leaves nothing to tell a
-- folder someone has just made, which holds nothing yet, from a page someone has just started: both
-- are an empty doc with no children. `made_as_folder` is the difference. It is set by New folder and by
-- every importer's folder (lib/import/git.ts `folderPage`, which mirrors share, and
-- lib/import/client-plan.ts), so a folder whose pages all went to the trash still opens as a folder.
-- It never makes a page a folder on its own: once the page has text, it is a doc that holds pages.
--
-- The importers' folders made before this migration are found by their import keys:
-- `git:<source>:dir:`, `git:mirror:<space>:dir:` and `client-plan:dir:`.

ALTER TABLE pages ADD COLUMN made_as_folder boolean NOT NULL DEFAULT false;
ALTER TABLE pages ADD CONSTRAINT pages_folder_is_doc CHECK (NOT made_as_folder OR kind = 'doc');

UPDATE pages SET made_as_folder = true
 WHERE kind = 'doc' AND import_key ~ '^(git:[a-z0-9-]+:dir:|git:mirror:[^:]+:dir:|client-plan:dir:)';
