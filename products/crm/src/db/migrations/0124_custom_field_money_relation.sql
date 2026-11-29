-- Two more custom field types (Corwin, 21 Oct: the "More field types" row of the
-- Twenty baseline). money holds an amount with its currency, stored in the
-- record's custom_fields as {"amountCentimes": "1250050", "currency": "USD"}
-- (integer cents as a string, as everywhere else). relation holds the id of one
-- other lead, contact, company or opportunity; target names which, set once
-- when the field is made and only on a relation.
--
-- Values stay in the jsonb object 0116 added, so no record table changes. The
-- type check is swapped for a wider one and target is a nullable column with
-- no default, so this is a catalogue change on a table of a few dozen rows.
-- To undo on a test database: ALTER TABLE custom_fields DROP COLUMN target and
-- restore 0116's type check; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE custom_fields DROP CONSTRAINT custom_fields_type_check;
ALTER TABLE custom_fields ADD CONSTRAINT custom_fields_type_check
  CHECK (type IN ('text', 'textarea', 'number', 'date', 'checkbox', 'select', 'multiselect', 'url', 'email', 'phone', 'money', 'relation'));

ALTER TABLE custom_fields ADD COLUMN target text
  CONSTRAINT custom_fields_target_check CHECK (target IN ('lead', 'contact', 'company', 'deal'));
ALTER TABLE custom_fields ADD CONSTRAINT custom_fields_relation_target CHECK ((type = 'relation') = (target IS NOT NULL));
