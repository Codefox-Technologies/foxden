-- 0015_document_visibility: the sharing ladder, made explicit.
--
-- Until now "who can see this document" was not a stored fact at all — it was
-- a shape hard-coded into one list query: a member saw rows where
-- `owner_id = me`, an admin saw every row. That has two problems. It is
-- invisible (nobody can tell you what the rule is without reading the query),
-- and it is unchoosable (an owner who wants a document kept off the admin's
-- org-wide outstanding list has no way to say so).
--
-- The column makes it a fact, on the suite ladder defined once in
-- `@codefox/shared/access`:
--
--   'org'     — everyone in the organization
--   'admins'  — the owner, the admins, and the document's own recipients
--   'private' — the owner and the recipients. No admin override.
--
-- DEFAULT 'admins' is chosen to be behaviour-preserving, and it is the whole
-- reason this migration is safe to deploy on a Friday: 'admins' is EXACTLY the
-- rule the list query already implements. Every existing document keeps every
-- reader it has today, and nothing an admin can currently see disappears.
-- Moving a document to 'private' is from here on a deliberate act by its owner,
-- never something a migration did to them.
--
-- Recipients keep access at every level and are not expressed here: they reach
-- a document through their signing token, which this column has never gated.
ALTER TABLE documents
  ADD COLUMN visibility text NOT NULL DEFAULT 'admins';

-- The list query's hot path is "rows at a level I may see, OR rows I own",
-- filtered to live documents and ordered by the keyset. Leading with
-- visibility keeps the level arm of that OR index-only; owner_id follows for
-- the admin owner-filter, which narrows within a level.
CREATE INDEX documents_visibility_owner_idx ON documents (visibility, owner_id);

-- A cheap guard against a value the application would have to fold anyway.
-- Text rather than an enum deliberately: Postgres cannot drop an enum label
-- transactionally, so a rung removed from the ladder later would leave a
-- permanent ghost in the type. A CHECK can simply be replaced.
ALTER TABLE documents
  ADD CONSTRAINT documents_visibility_check
  CHECK (visibility IN ('org', 'admins', 'private'));
