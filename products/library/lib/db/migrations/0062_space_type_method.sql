-- Library, 0062: a space type's method (build phase release 5, items 4 and 5; ruling D5; design §7.2, §8.1;
-- lib/templates/starting.ts, lib/pages/lint.ts). Self-contained: two columns on space_types (0043), referencing pages;
-- nothing else changes, and no row is rewritten.
--
-- - `starting_template_id`: the organisation template every new space of the type starts from, an admin's choice
--   (Settings, Space types, or define_space_type's starting_template). NULL is none, what every type 0062 finds has, so
--   an upgrade copies nothing into anybody's space. The page must be a live organisation template when a space is made
--   (lib/templates/starting.ts reads it then); a page that stopped being one, or went to the trash, is treated as none.
--   A page removed for good sets it back to none, and only it: the composite key's other column stays.
-- - `stale_after_days`: how long a page of the type's spaces may go unchanged (and unreviewed) before lint calls it
--   stale, 1 to 3650 days. NULL, what every type 0062 finds and every new one has, reads as 180 (lib/spaces/types.ts
--   `DEFAULT_STALE_DAYS`) until an admin sets it; the CHECK holds NULL on purpose, for those types.

ALTER TABLE space_types ADD COLUMN starting_template_id text;
ALTER TABLE space_types
  ADD CONSTRAINT space_types_starting_template_fk FOREIGN KEY (organisation_id, starting_template_id)
    REFERENCES pages (organisation_id, id) ON DELETE SET NULL (starting_template_id);

ALTER TABLE space_types ADD COLUMN stale_after_days integer
  CHECK (stale_after_days IS NULL OR stale_after_days BETWEEN 1 AND 3650);
