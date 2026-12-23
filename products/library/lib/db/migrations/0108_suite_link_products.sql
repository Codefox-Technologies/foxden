-- Library, 0108: which products a page links into is the suite graph's to list, not these constraints'. 0039 let a
-- link name a record in exactly three products and let an organisation hold a switch for exactly those three, so a
-- page could not hold a link into a fourth once the graph reached one, and nobody could switch it on. The closed
-- list is the contract's (`SUITE_GRAPH_APPS`, `@codefox/shared/contracts/suite-graph.ts`), read by the one function
-- that writes a link's three columns (`parseSuiteTarget`) and the one that writes a switch (`setSuiteLinks`); the
-- constraints keep the shape: all three link columns or none, an app id of letters, a type of letters and an id of
-- the characters a record ref may hold.
--
-- Cost: each new constraint is checked against every row of its table once (one pass, no rewrite; `suite_settings`
-- holds a few rows per organisation). Every row that held under the old constraints holds under these.

ALTER TABLE links DROP CONSTRAINT links_suite_target;
ALTER TABLE links ADD CONSTRAINT links_suite_target CHECK (
  (target_app IS NULL AND target_record_type IS NULL AND target_record_id IS NULL)
  OR (target_app ~ '^[a-z]+$' AND target_record_type ~ '^[a-z]+$' AND target_record_id ~ '^[A-Za-z0-9_]{1,80}$')
);

ALTER TABLE suite_settings DROP CONSTRAINT suite_settings_app_check;
ALTER TABLE suite_settings ADD CONSTRAINT suite_settings_app_check CHECK (app ~ '^[a-z]+$');
