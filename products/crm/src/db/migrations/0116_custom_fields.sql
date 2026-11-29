-- Custom fields on leads, contacts, companies and opportunities (runtime
-- configurability; Anselm, 5 Oct: configurable CRM; Corwin, 16 Oct: the next row
-- of the Twenty baseline, as a proof of concept). An admin defines a field as
-- a row here; a record keeps its values in one jsonb object, custom_fields,
-- keyed by the field's key (modules/custom-fields). No column is ever added at
-- runtime, so defining a field is an insert, never a schema change.
--
-- key is the stable id: what list_fields, the report engine, the MCP tools and
-- the stored values call the field. It is made once from the first label and
-- never changes, and it stays taken after an archive so a restored field finds
-- its values again. options is the dropdown's [{value, label, tone, archived}]
-- for the select types, in order, and [] for the rest.
--
-- Every existing record reads {} (no values), so production looks exactly as
-- before. A constant default is a catalogue change, not a table rewrite; the
-- short lock timeout keeps a busy table from queueing writes behind it. The
-- check keeps the column an object: drizzle stringifies a jsonb input, and an
-- already-stringified value stored as a jsonb string would turn the next
-- "||" into an array. To undo on a test database: DROP TABLE custom_fields;
-- ALTER TABLE <each> DROP COLUMN custom_fields; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

CREATE TABLE custom_fields (
  id text PRIMARY KEY,
  entity text NOT NULL CHECK (entity IN ('lead', 'contact', 'company', 'deal')),
  key text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,39}$'),
  label text NOT NULL CHECK (char_length(btrim(label)) BETWEEN 1 AND 60),
  type text NOT NULL CHECK (type IN ('text', 'textarea', 'number', 'date', 'checkbox', 'select', 'multiselect', 'url', 'email', 'phone')),
  options jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(options) = 'array'),
  in_list boolean NOT NULL DEFAULT false,
  position integer NOT NULL,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (entity, key)
);

ALTER TABLE leads ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT leads_custom_fields_object CHECK (jsonb_typeof(custom_fields) = 'object');
ALTER TABLE contacts ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT contacts_custom_fields_object CHECK (jsonb_typeof(custom_fields) = 'object');
ALTER TABLE companies ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT companies_custom_fields_object CHECK (jsonb_typeof(custom_fields) = 'object');
ALTER TABLE deals ADD COLUMN custom_fields jsonb NOT NULL DEFAULT '{}'::jsonb
  CONSTRAINT deals_custom_fields_object CHECK (jsonb_typeof(custom_fields) = 'object');
