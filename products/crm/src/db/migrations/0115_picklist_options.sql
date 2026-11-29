-- Picklists as rows (runtime configurability; Corwin, 16 Oct): what a lead
-- source or a company size slug cannot say on its own. Its label, its colour
-- (one of the Badge's tone words, modules/settings/picklists.ts), whether it is
-- the one the New Lead form starts on, and when it was archived.
--
-- The settings lead_sources and company_sizes stay the ordered list of active
-- values every form, refusal and reader already uses; a row only dresses a
-- value. A value with no row reads exactly as before, so a new empty table
-- changes nothing on production. At most one default per list, enforced here
-- rather than in code, so two concurrent "make this the default" writes cannot
-- both win.
--
-- A new table takes no lock on any existing one. To undo on a test database:
-- DROP TABLE picklist_options; production rolls back the image instead.
SET LOCAL lock_timeout = '5s';

CREATE TABLE picklist_options (
  list text NOT NULL CHECK (list IN ('lead_source', 'company_size')),
  value text NOT NULL,
  label text CHECK (char_length(label) BETWEEN 1 AND 60),
  color text CHECK (color IN ('neutral', 'accent', 'good', 'warning', 'serious', 'outline')),
  is_default boolean NOT NULL DEFAULT false,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (list, value)
);

CREATE UNIQUE INDEX picklist_options_one_default ON picklist_options (list) WHERE is_default;
