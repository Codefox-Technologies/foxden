-- Sechura Work, 0044: role bundles and access rules a template can own (Merge-P4-3a, lane TK's note).
--
-- A template package carries lane RR's sections (roleBundles, accessRules) like any other, so an
-- install owns its bundles and rules under `tpl.<namespace>.<key>` as 0040 lets it own types,
-- boards and policies. Only an install creates such a key (lib/changesets/proposals.ts
-- checkReservedKeys), and existing rows are unchanged: every plain key still matches.
--
-- 0044 was lane TK's number, unused by the lane; this is TK's merge work.

ALTER TABLE role_bundle DROP CONSTRAINT role_bundle_key_check;
ALTER TABLE role_bundle ADD CONSTRAINT role_bundle_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE access_rule DROP CONSTRAINT access_rule_key_check;
ALTER TABLE access_rule ADD CONSTRAINT access_rule_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
