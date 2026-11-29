-- Library, 0042a: a product's own space (0042) stays valid when spaces take types (0043).
--
-- 0042 (main) and 0043 (space types) were written apart. 0042 holds a space a product's first filing makes to
-- `kind = 'team'`; 0043 turns every team space into `kind = 'shared'` with the Team spaces type, so on a database
-- where a product has already filed, 0043's UPDATE would break 0042's check. This sorts between the two (the
-- runner applies files in name order, each once), so it runs before 0043 wherever 0043 is still to come, and
-- after it wherever 0043 ran first. Either way the check below holds: before 0043 a product's space is `team`,
-- after it `shared` (and `spaces_typed` gives it a type). An applied migration is never edited, so this is a file.

ALTER TABLE spaces DROP CONSTRAINT spaces_suite_made_team;
ALTER TABLE spaces ADD CONSTRAINT spaces_suite_made_shared CHECK (created_channel <> 'suite' OR (kind IN ('team','shared') AND created_by IS NULL AND suite_app IS NOT NULL));
