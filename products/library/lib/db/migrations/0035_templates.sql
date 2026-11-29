-- Library, 0035: templates (design §7.2; products/library/docs/templates.md). Self-contained: it changes
-- pages and spaces, and makes no table.
--
-- 1. `pages.template_scope`: a page that is a template, and for whom. `space` is a template for its own
--    space, marked by the space's editors; `organisation` is one for every space in the organisation,
--    marked by an admin. NULL is an ordinary page. A template's pages inside it come with it when it is
--    copied; they are not templates themselves. "New from template" offers only templates its person can
--    read (§7.5), so a template in a space they cannot open is never offered or named to them.
-- 2. `spaces.offer_organisation_templates`: whether "New from template" in this space offers the
--    organisation's templates beside its own, its managers' switch. On for every space, old and new.
--
-- Vulpes ships no templates: every one is a page some person here made one.

ALTER TABLE pages
  ADD COLUMN template_scope text CHECK (template_scope IN ('space','organisation'));
CREATE INDEX pages_template_idx ON pages (organisation_id, template_scope) WHERE template_scope IS NOT NULL;

ALTER TABLE spaces
  ADD COLUMN offer_organisation_templates boolean NOT NULL DEFAULT true;
