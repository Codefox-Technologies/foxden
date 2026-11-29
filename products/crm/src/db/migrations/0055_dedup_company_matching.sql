-- F-3: reject duplicate leads / contacts / partners. Identity is a person AND a
-- company together. Company matching is computed in the application across four
-- layers (normalize / acronym / trigram / alias); the DB provides the trigram
-- operator, an alias table, and a tunable threshold.

-- Layer 3 (trigram): fuzzy company-name similarity for typos and variants.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX companies_normalized_name_trgm ON companies USING gin (normalized_name gin_trgm_ops);

-- Layer 4 (alias): curated equivalences the acronym/trigram layers get wrong, in
-- either direction. `alias` holds a normalized company-name string.
CREATE TABLE company_aliases (
  id         text PRIMARY KEY,
  alias      text NOT NULL,
  company_id text NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by text REFERENCES users(id) ON DELETE SET NULL
);
CREATE UNIQUE INDEX company_aliases_alias_company_uq ON company_aliases(alias, company_id);
CREATE INDEX company_aliases_alias_idx ON company_aliases(alias);

-- A tiny key/value store for values that must be tunable WITHOUT a deploy — the
-- trigram threshold is only discoverable against real data. Not a settings
-- framework; more keys land here only when a second live-tunable appears.
CREATE TABLE app_settings (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users(id) ON DELETE SET NULL
);
INSERT INTO app_settings (key, value) VALUES ('company_match_threshold', '0.6');

-- One Partner per contact per brand. The convert path and MCP create_partner
-- never deduped, so production MAY hold duplicate (contact_id, brand_id) rows —
-- and those rows can carry payouts / deal attribution that must not be destroyed
-- (this change stops new duplicates; cleaning existing ones is out of scope, a
-- merge tool with its own risk). So add the constraint only when the table is
-- already clean; otherwise skip with a notice and let the app-layer reject hold
-- the line until a reviewed dedupe migration lands. Never fails the deploy,
-- never deletes a row.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM partners GROUP BY contact_id, brand_id HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX partners_contact_brand_uq ON partners (contact_id, brand_id);
  ELSE
    RAISE NOTICE 'partners_contact_brand_uq skipped: duplicate (contact_id, brand_id) partners exist; app-layer reject still applies. Resolve with a reviewed dedupe migration.';
  END IF;
END $$;
