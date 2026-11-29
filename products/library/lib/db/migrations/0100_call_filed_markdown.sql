-- Library, 0100: what the brain last filed for a call on each of its pages (B2; docs/brain.md, "Call notes", point 5).
-- A call Arctic sends again is merged onto its page: the difference between the brain's last text and its new one is
-- applied to the page as it stands, so what a person wrote there stays. That needs the brain's own last text, and the
-- page's versions cannot give it once the brain has written a person's lines back with its own (production, Nov 2026:
-- a person's note dropped off the current version on the second re-send).
--
-- Additive: one nullable column. No row is rewritten: NULL for every call page filed before this migration, which the
-- next filing reads as "not remembered" and fills (lib/brain/listen/file.ts, lib/brain/refile.ts `ownTextBefore`). It holds the page's own
-- text, so a purge of the page rewrites it with the versions (lib/write/purge.ts), and it goes with the row when the
-- call is forgotten.

ALTER TABLE brain_call_pages ADD COLUMN filed_markdown text;

-- The same for a briefing (B4), whose re-run merged against "the version the brain last wrote" and so had the same
-- fault: the brain's own last text for a page it keeps that has no row of its own to hold it. One row per page, made at
-- the brain's next write of the page; none for any page there is now. A copy of the page's text, so a purge of the page
-- rewrites it (lib/write/purge.ts), and it goes with the page when the page is deleted for good.
CREATE TABLE brain_filed_texts (
  organisation_id text NOT NULL,
  page_id         text PRIMARY KEY,
  filed_markdown  text NOT NULL,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE
);
