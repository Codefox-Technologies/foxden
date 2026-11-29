-- Library, 0077: a space type's instructions for agents (hardening pass H5, "the method ships"; lib/pages/instructions.ts,
-- lib/templates/starters.ts). Self-contained: one column on space_types (0043), referencing pages as 0062's does; nothing
-- else changes, and no row is rewritten.
--
-- - `instructions_template_id`: the organisation template every space of the type follows as its instructions for
--   agents, unless the space has an instructions page of its own (the key `instructions`, 0047), which wins. One page
--   for every space of the type, never a copy in each. An admin's choice (Settings, Space types; define_space_type's
--   instructions_template; Settings, Templates' "Add the starter templates", which gives it to every type that has
--   none). NULL is none, what every type 0077 finds has, so an upgrade tells no agent anything new until an admin acts.
--   A page that stopped being an organisation template, or went to the trash, is read as none; a page removed for
--   good sets it back to none, and only it.

ALTER TABLE space_types ADD COLUMN instructions_template_id text;
ALTER TABLE space_types
  ADD CONSTRAINT space_types_instructions_template_fk FOREIGN KEY (organisation_id, instructions_template_id)
    REFERENCES pages (organisation_id, id) ON DELETE SET NULL (instructions_template_id);
