-- 0001_init: full V1 schema for Codefox Auth — the suite's authority for
-- identities, organizations and per-app access grants.
--
-- Never edit an applied migration; add a new file instead. The runner keeps a
-- checksum ledger (`schema_migrations`) and hard-fails on a modified file, so a
-- second `db-migrate.mjs` run against an up-to-date database is a no-op by the
-- ledger, not by guards in the DDL below.
--
-- Every partial index and CHECK here is load-bearing. Where an invariant can be
-- a database fact it is one, because the alternative is a code check some later
-- task forgets — and the things this schema is protecting are "which client can
-- see Codefox's own CRM" and "who still has access after being fired".

-- ── Enums ────────────────────────────────────────────────────────────
-- app_id and revocation_reason are generated from the shared contract
-- (`@codefox/shared/contracts/events.ts` APP_IDS / REVOCATION_REASONS) and
-- must stay identical to it. `src/db/schema/schema.test.ts` asserts the Drizzle
-- enums match the shared arrays; `tests/integration/schema.test.ts` asserts the
-- *database* types match too, so drift fails CI rather than a consumer.
CREATE TYPE app_id AS ENUM ('recall', 'fennec', 'pulse', 'management');
CREATE TYPE revocation_reason AS ENUM ('identity_suspended', 'identity_deleted', 'grant_revoked', 'grant_expired', 'app_disabled', 'org_offboarded');
CREATE TYPE org_kind AS ENUM ('home', 'client');
CREATE TYPE org_status AS ENUM ('active', 'suspended', 'offboarded');
CREATE TYPE identity_status AS ENUM ('active', 'suspended');
CREATE TYPE signing_key_status AS ENUM ('active', 'next', 'retired');
CREATE TYPE access_event_kind AS ENUM ('granted', 'revoked');

-- ── Organizations ────────────────────────────────────────────────────
CREATE TABLE orgs (
  id text PRIMARY KEY,
  name text NOT NULL,
  -- NULLABLE: a client org may have no domain of its own.
  domain text UNIQUE,
  kind org_kind NOT NULL DEFAULT 'client',
  status org_status NOT NULL DEFAULT 'active',
  -- FALSE by default: mapping a domain to an org must not admit every account
  -- on that domain. A domain is not a membership list — invitations are.
  auto_provision boolean NOT NULL DEFAULT false,
  app_enabled jsonb NOT NULL DEFAULT '{}'::jsonb,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  suspended_at timestamptz
);

-- Exactly one home org, enforced by the database. The code that refuses
-- home-org-only apps (fennec, management) to client orgs asks "is this the home
-- org?"; that question has a safe answer only while "the home org" is singular.
CREATE UNIQUE INDEX orgs_single_home ON orgs(kind) WHERE kind = 'home';

-- ── Identities ───────────────────────────────────────────────────────
-- An identity belongs to exactly ONE org (org_id NOT NULL, no join table). A
-- person in two orgs is two identities — which is what makes "suspend this
-- client" a bounded operation instead of a graph traversal.
CREATE TABLE identities (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text,
  image text,
  status identity_status NOT NULL DEFAULT 'active',
  org_id text NOT NULL REFERENCES orgs(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_login_at timestamptz
);
CREATE INDEX identities_org_idx ON identities(org_id);

-- The provider subject is the identity; email is a display attribute that the
-- IdP can change or reassign. A link is keyed on (provider, subject), never on
-- the address.
CREATE TABLE sso_links (
  id text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  provider text NOT NULL,
  subject text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sso_links_provider_subject_uq ON sso_links(provider, subject);
CREATE INDEX sso_links_identity_idx ON sso_links(identity_id);

-- Opaque server-side sessions for the CONSOLE's own admins. Deliberately not
-- this service's own assertions: the console must not depend on the issuer it
-- administers, or a broken issuer locks out the person who would fix it.
CREATE TABLE auth_sessions (
  id text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_sessions_identity_idx ON auth_sessions(identity_id);

-- The membership list a domain mapping is not. Delivery is out-of-band: the
-- console returns an invite URL for an admin to send. This service has no mail
-- infrastructure and needs none.
CREATE TABLE invitations (
  id text PRIMARY KEY,
  email text NOT NULL,
  org_id text NOT NULL REFERENCES orgs(id),
  name text,
  -- hashToken(token, 'invite') under THIS service's `codefox-auth:` purpose
  -- prefix. Never Fennec's `codefox-crm:`.
  token_hash text NOT NULL UNIQUE,
  invited_by text REFERENCES identities(id) ON DELETE SET NULL,
  -- [{ app, role }] applied on accept; roles verbatim in the target app's own
  -- vocabulary.
  apps jsonb NOT NULL DEFAULT '[]'::jsonb,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  accepted_identity_id text REFERENCES identities(id) ON DELETE SET NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invitations_email_idx ON invitations(email);
CREATE INDEX invitations_org_idx ON invitations(org_id);

-- identity <-> product-account mapping. This table is why no foreign key in
-- Recall or Fennec is ever rewritten: each product keeps its own user ids, and
-- a revocation names the row a product must act on (external_user_id) without
-- that product having heard of `idn_*` ids.
CREATE TABLE app_identities (
  id text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  app app_id NOT NULL,
  external_user_id text NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now()
);
-- Two identities may not claim one product account...
CREATE UNIQUE INDEX app_identities_app_external_uq ON app_identities(app, external_user_id);
-- ...and one identity may not hold two accounts in one product.
CREATE UNIQUE INDEX app_identities_identity_app_uq ON app_identities(identity_id, app);

-- ── Access ───────────────────────────────────────────────────────────
-- `role` is stored VERBATIM in the target app's own vocabulary and is NEVER
-- mapped across apps. Fennec's 'owner' and Recall's 'admin' are different words
-- for different powers over different data; a translation between them would be
-- privilege escalation wearing a convenience hat.
CREATE TABLE app_grants (
  id text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  app app_id NOT NULL,
  role text NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  granted_by text REFERENCES identities(id) ON DELETE SET NULL
);
-- At most one LIVE grant per (identity, app). Partial on revoked_at IS NULL, so
-- granting twice is idempotent AND revoking preserves history — a plain unique
-- would force DELETE-on-revoke and lose the trail.
CREATE UNIQUE INDEX app_grants_live_uq ON app_grants(identity_id, app) WHERE revoked_at IS NULL;
CREATE INDEX app_grants_identity_idx ON app_grants(identity_id);

-- The access-change feed: append-only, ONE monotonic cursor, both directions.
--
-- One table with a `kind` column rather than two tables, because consumers fold
-- per (identity, app) keeping the HIGHEST cursor. Two tables would mean two
-- independent bigserial sequences with no defined ordering between them, so a
-- consumer could not tell whether a grant or a revocation happened last — which
-- is the only question this feed exists to answer. Back-compat for the
-- revocation-only consumers is structural: the feed endpoint defaults to
-- ?kinds=revoked.
CREATE TABLE access_events (
  id text PRIMARY KEY,
  cursor bigserial NOT NULL UNIQUE,
  kind access_event_kind NOT NULL,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  app app_id NOT NULL,
  -- Copied from app_identities at write time, not joined at read time: the row
  -- must stay replayable after the mapping is gone.
  external_user_id text NOT NULL,
  reason revocation_reason,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A revocation always carries a reason; a grant never does. Enforced here so
  -- a malformed row cannot reach a consumer whose schema requires the field.
  CONSTRAINT access_events_reason_ck CHECK ((kind = 'revoked') = (reason IS NOT NULL))
);
CREATE INDEX access_events_app_cursor_idx ON access_events(app, cursor);
CREATE INDEX access_events_identity_idx ON access_events(identity_id);

-- ── Signing keyring ──────────────────────────────────────────────────
-- `kid` (public, RFC 7638 thumbprint, rotates with the keypair) and
-- `key_version` (which APP_SECRET-derived AES key wrapped the private half at
-- rest) are DIFFERENT AXES. Rotating one must not require rotating the other,
-- which is why both are stored.
CREATE TABLE signing_keys (
  id text PRIMARY KEY,
  kid text NOT NULL UNIQUE,
  key_version integer NOT NULL,
  -- Ed25519 only. A second algorithm is the thing algorithm-confusion attacks
  -- confuse a verifier with; the fix starts with never storing one.
  alg text NOT NULL DEFAULT 'EdDSA',
  public_jwk jsonb NOT NULL,
  -- AES-256-GCM under purposeKey('signing', key_version). Never logged.
  private_key_encrypted text NOT NULL,
  status signing_key_status NOT NULL DEFAULT 'next',
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  CONSTRAINT signing_keys_alg_ck CHECK (alg = 'EdDSA')
);
CREATE INDEX signing_keys_status_idx ON signing_keys(status);

-- ── Audit ────────────────────────────────────────────────────────────
-- Action naming: lowercase_noun.past_tense_verb ('invitation.created',
-- 'grant.revoked', 'org.suspended'), copied from Fennec's writeAudit call
-- sites. actor is SET NULL on delete, never cascade: removing a person must not
-- erase the record of what they did.
CREATE TABLE audit_log (
  id text PRIMARY KEY,
  actor_identity_id text REFERENCES identities(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before jsonb,
  after jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log(entity_type, entity_id);
CREATE INDEX audit_log_created_idx ON audit_log(created_at);
CREATE INDEX audit_log_actor_idx ON audit_log(actor_identity_id);
