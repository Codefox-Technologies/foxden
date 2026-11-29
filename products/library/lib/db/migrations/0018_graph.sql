-- Library, 0018: the graph (docs/2026-10-30-library-design.md §7.3, §7.4, §22).
--
-- 1. `links.since`: when a link first appeared in its page, so the graph can replay itself growing
--    from version history (§7.4's time control). lib/links/write.ts rewrites a page's links from each
--    new version and carries each link's `since` across from the row it replaces (the same target and
--    type, or the same page it resolves to, so a rename's rewrite keeps it); a link new in this
--    version takes the version's own time, which an importer sets to its commit's or file's time
--    (Appendix A.3). The links already indexed take the first version of their page whose text holds
--    the link as written: a link removed and written again counts from the first time.
-- 2. `spaces.graph_colour`: the colour a space wears in the graph, a manager's choice (Settings): 1 to
--    3, the graph palette's slots (components/graph/palette.ts, validated there), 0 for none (the
--    neutral every unnamed space wears), NULL for the default, which colours a space by its kind.
--    Three, because three is what the palette holds for a view where any two nodes may sit side by
--    side (the categorical colour method's all-pairs gate); every space is named by its cluster label
--    as well, so colour is never all that says which space a page is in.

ALTER TABLE links ADD COLUMN since timestamptz NOT NULL DEFAULT now();
UPDATE links l
   SET since = coalesce(
     (SELECT min(v.created_at) FROM versions v
       WHERE v.page_id = l.from_page_id AND v.number <= l.from_version AND v.markdown IS NOT NULL AND strpos(v.markdown, l.target) > 0),
     (SELECT v.created_at FROM versions v WHERE v.page_id = l.from_page_id AND v.number = l.from_version),
     l.since);

ALTER TABLE spaces ADD COLUMN graph_colour smallint;
ALTER TABLE spaces ADD CONSTRAINT spaces_graph_colour_check CHECK (graph_colour BETWEEN 0 AND 3);
