-- Cape, 0105: contacts. A saved person with one or more numbers, so an agent can see who she calls and add a number
-- she wants to keep ("there is no way I can see the list of contacts, literally"). Until now a name lived only on a call
-- list's row, in Fennec's answer cache or nowhere.
--
-- A contact is one client's, as every call is: two clients may hold the same customer's number, and each keeps its
-- own name for it. A number is on at most one live contact of a client, so a lookup by number gives one name. An
-- archived contact keeps its numbers (its calls still read), and lets them go: `active` is the contact's own state,
-- copied onto its numbers so the uniqueness is a database fact. Additive: two new tables.
CREATE TABLE IF NOT EXISTS contacts (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  company text CHECK (company IS NULL OR length(company) <= 120),
  email text CHECK (email IS NULL OR length(email) <= 200),
  notes text CHECK (notes IS NULL OR length(notes) <= 2000),
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_by text REFERENCES users(id) ON DELETE RESTRICT,
  archived_at timestamptz,
  CONSTRAINT contacts_scope_fk FOREIGN KEY (client_id, tenant_id) REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT contacts_archived_pair CHECK ((archived_at IS NULL) = (archived_by IS NULL))
);
CREATE INDEX IF NOT EXISTS contacts_list_idx ON contacts (tenant_id, lower(name), id) WHERE archived_at IS NULL;

CREATE TABLE IF NOT EXISTS contact_numbers (
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  client_id text NOT NULL,
  e164 text NOT NULL CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  label text NOT NULL DEFAULT 'Mobile' CHECK (length(label) BETWEEN 1 AND 40),
  position smallint NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  PRIMARY KEY (contact_id, e164)
);
CREATE UNIQUE INDEX IF NOT EXISTS contact_numbers_one_contact ON contact_numbers (client_id, e164) WHERE active;
CREATE INDEX IF NOT EXISTS contact_numbers_e164_idx ON contact_numbers (e164);
