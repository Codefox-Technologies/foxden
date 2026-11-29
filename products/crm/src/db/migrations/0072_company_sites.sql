-- Sites: the places a company actually operates from.
--
-- From the Acme scoping call (2 September, Anselm's build plan): "Company,
-- then sites under it, then contacts under sites. A contact can sit on more than
-- one site." Their reps quote a hospital group per branch, and the branch — not
-- the head office — is who receives the equipment.
--
-- Today the only geography a company carries is `companies.location`, a single
-- free-text region string added at go-live (migration 0027) and denormalized
-- onto leads, contacts, companies and deals so each record names its own region.
-- That column answers "where is this company, roughly" and cannot answer "which
-- of their four branches is this order for" — one row cannot hold four
-- addresses, and nothing can hang a contact off one of them.
--
-- So sites are a real table rather than another free-text column. `location` is
-- kept alongside `address` and spelled the same as everywhere else in the schema
-- so the Region vocabulary stays one vocabulary; `address` is the street address
-- the site is known by.
--
-- Generic on purpose: this ships in Fennec upstream, not in a client fork. Any
-- CRM with a customer larger than one building needs it.

CREATE TABLE sites (
  id text PRIMARY KEY,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  name text NOT NULL,

  -- The street address. Free text and single-column deliberately: this is
  -- displayed and printed on a quote, never parsed or geocoded, and a
  -- five-column postal schema would be five columns of nulls for the
  -- half of the world that does not fit it.
  address text,

  -- The same free-text region column every other entity carries (0027), so a
  -- site reads "South Africa" the way its company does. Not yet wired into the
  -- Region filter's dropdown (`modules/regions`) — that reads across the five
  -- entities a rep filters by, and sites are not one of them.
  location text,

  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),

  -- One site per name per company. Creating "Cape Town" twice is a mistake, not
  -- a second branch, and this is what lets the importer and the MCP tool be
  -- re-run without minting duplicates. Named, so the constraint in the database
  -- is the one the drizzle schema says it is.
  CONSTRAINT sites_company_name_key UNIQUE (company_id, name)
);

-- "Which sites does this company have?" — the company detail page, every read.
CREATE INDEX sites_company_idx ON sites (company_id);

-- Which people are at which site. A contact can sit on more than one, which is
-- the whole reason this is a table and not a column on `contacts`.
--
-- No surrogate id, unlike deal_contacts (0066): that table carries state of its
-- own (the lead it came from, the activities the attach swept) and its rows are
-- addressed individually. A site membership carries nothing but the pair, so the
-- pair is the key, and attaching twice is an ON CONFLICT DO NOTHING no-op.
CREATE TABLE site_contacts (
  site_id text NOT NULL REFERENCES sites(id) ON DELETE CASCADE,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  added_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (site_id, contact_id)
);

-- "Which sites is this person at?" — the contact detail page. The leading
-- site_id is already covered by the primary key's index.
CREATE INDEX site_contacts_contact_idx ON site_contacts (contact_id);
