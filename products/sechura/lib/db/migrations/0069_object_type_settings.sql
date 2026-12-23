-- Lane CFG-MEANING: what a record type's fields MEAN, as configuration on the type.
--
-- `settings` holds, per object type (lib/core/roles.ts TypeSettings):
--   roles.status               the main status field's key (My Work's stage, Home, search, link chips, ...);
--   roles.deadline.field       the date field My Work and Home count as due;
--   roles.deadline.status      the status whose done or cancelled stage means that deadline is met;
--   roles.myWorkPeople         the person and people fields that put a record on someone's My Work;
--   labels.title, labels.number the Title and ID columns' names;
--   plural                     the plural noun ("Properties" where the type is "Property").
--
-- NULL (every existing type) and any key left out mean today's behaviour, which lib/core/roles.ts derives
-- exactly as the code did before: the first status field, the first date field named due or deadline (else
-- the first date field), every person field, "Title", "ID" and the name plus "s". So nothing changes until
-- someone changes it. An empty object is never stored: a write that clears everything writes NULL.
--
-- Cost: adding a nullable column with no default is a catalogue change only (no table rewrite), and
-- object_type has one row per type, never per record: the same few milliseconds on a 100k-record board as
-- on an empty one. The record tables are not touched.

ALTER TABLE object_type ADD COLUMN settings jsonb;
ALTER TABLE object_type ADD CONSTRAINT object_type_settings_object
  CHECK (settings IS NULL OR (jsonb_typeof(settings) = 'object' AND settings <> '{}'::jsonb));
