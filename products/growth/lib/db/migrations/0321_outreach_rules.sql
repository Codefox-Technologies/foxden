-- Outreach (round B, B6, DESIGN 5.2, 6 Dec 2026), migration B: the rules by region. One row per region the company has
-- a rule for, `*` (the default, which covers every region without one of its own) always among them; every version of
-- every rule, kept (the runtime login may add a version and set `ended_at` when a region's rule is turned off, and
-- nothing else: `scripts/runtime-role.mjs`); and the companies nobody is ever to reach.

CREATE TABLE outreach_rules (
  region text PRIMARY KEY CONSTRAINT outreach_rules_region_check CHECK (region ~ '^([A-Z]{2}|EU|\*)$'),
  current_version integer NOT NULL CONSTRAINT outreach_rules_version_check CHECK (current_version >= 1),
  -- The preset it started from, or null for a rule written by hand (and for `*`).
  preset text,
  switched_on_by text REFERENCES users(id) ON DELETE SET NULL,
  switched_on_at timestamptz,
  -- "Note who checked it": a record only, which changes nothing about sending.
  checked_by text REFERENCES users(id) ON DELETE SET NULL,
  checked_at timestamptz,
  checked_note text CONSTRAINT outreach_rules_checked_note_check CHECK (char_length(checked_note) <= 500),
  library_file_id text
);

CREATE TABLE outreach_rule_versions (
  id text PRIMARY KEY,
  region text NOT NULL CONSTRAINT outreach_rule_versions_region_check CHECK (region ~ '^([A-Z]{2}|EU|\*)$'),
  version integer NOT NULL CONSTRAINT outreach_rule_versions_version_check CHECK (version >= 1),
  -- The rule (`lib/outbound/rules/schema.ts`).
  rule jsonb NOT NULL,
  changed_by text REFERENCES users(id) ON DELETE SET NULL,
  changed_via text NOT NULL CONSTRAINT outreach_rule_versions_via_check CHECK (changed_via IN ('migration', 'screen', 'tool')),
  changed_at timestamptz NOT NULL DEFAULT now(),
  note text CONSTRAINT outreach_rule_versions_note_check CHECK (char_length(note) <= 500),
  -- Set on the row (never deleted) when the region's rule is turned off: the history stays. Turned on again, the region
  -- starts at its next version.
  ended_at timestamptz,
  CONSTRAINT outreach_rule_versions_region_version_key UNIQUE (region, version)
);

CREATE TABLE outreach_blocked_companies (
  -- A company's registrable domain: never reach anyone at it (a customer, a partner, a rival, one that asked).
  domain text PRIMARY KEY CONSTRAINT outreach_blocked_companies_domain_check CHECK (domain = lower(domain) AND char_length(domain) BETWEEN 3 AND 253),
  why text NOT NULL CONSTRAINT outreach_blocked_companies_why_check CHECK (why IN ('customer', 'partner', 'rival', 'asked', 'other')),
  note text CONSTRAINT outreach_blocked_companies_note_check CHECK (char_length(note) <= 300),
  added_by text REFERENCES users(id) ON DELETE SET NULL,
  added_at timestamptz NOT NULL DEFAULT now()
);

-- The default rule, `*`, version 1 (DESIGN 4.3): cold email allowed everywhere, every message saying who it is from and
-- how to stop. A row like any other, so a company may change it. `DEFAULT_RULE` in `lib/outbound/rules/default.ts` is
-- the same rule, and `lib/outbound/ground.int.test.ts` holds the two to each other on a fresh database.
INSERT INTO outreach_rule_versions (id, region, version, rule, changed_via) VALUES (
  'rgr_everywhere_1', '*', 1,
  '{"region":"*","electronic":{"cold_named":"opt_out","cold_role":"opt_out","cold_individual":"opt_out","unknown_subscriber":"as_corporate","customer":"allowed","enquired_months":null},"tracking":"allowed","must_carry":{"identity":true,"stop_link":true,"postal_address":false,"contact_details":false,"ad_notice":null,"source_line":false,"objection_line":false,"privacy_link":false,"consent_ask":null},"opt_out_days":0,"words":"Everywhere: cold email allowed. Every message says who it is from and how to stop.","citations":[]}',
  'migration'
);
INSERT INTO outreach_rules (region, current_version) VALUES ('*', 1);
