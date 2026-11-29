-- Library, 0009: what a person last saw of a page (docs/2026-10-30-library-design.md §6.4).
--
-- `page_visits.seen_version` is the version a person was shown the last time they opened a page, so
-- coming back after someone else changed it offers the comparison from there ("what changed since I
-- last looked"). NULL for a visit recorded before this column, or for a page with no version yet.
--
-- It points at a real version. A version that goes (a move to another space that leaves the history
-- behind, §8.1, or the trash's final removal, §7.1) clears the mark and keeps the visit, so recents
-- are untouched and the offer is simply not made.
--
-- Moving a page and the trash's final removal need nothing new: both write `audit` (0001), and the
-- version deletes they make run inside `SET LOCAL library.purge = 'on'`, which 0001's trigger allows.

ALTER TABLE page_visits ADD COLUMN seen_version integer;
ALTER TABLE page_visits
  ADD CONSTRAINT page_visits_seen_version_fk FOREIGN KEY (page_id, seen_version)
    REFERENCES versions (page_id, number) ON DELETE SET NULL (seen_version);
CREATE INDEX page_visits_seen_idx ON page_visits (page_id, seen_version) WHERE seen_version IS NOT NULL;
