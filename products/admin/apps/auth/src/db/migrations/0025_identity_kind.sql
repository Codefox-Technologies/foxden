-- 0025_identity_kind: the first non-human principal. An identity is a `person`
-- (everyone until now) or an `agent`: an always-on service that reaches the
-- products through the codefox suite MCP under its own name. The console
-- creates, grants, credentials and revokes it (modules/identities
-- createAgentIdentity, modules/mcp-keys createAgentSuiteKey); docs/access-model.md
-- §Agents is the description.
--
-- identities.kind: every existing row is a person, which the default makes
-- true without a backfill. An agent never signs in: the sign-in paths refuse
-- it, and linkSsoSubject refuses to bind a provider subject to it, so it never
-- holds an sso_links row and no first sign-in can claim it.
--
-- identities.owner_identity_id: the person answerable for an agent, chosen
-- when it is created. NULL for every person; the check keeps it that way.
-- SET NULL is the backstop if a person row is ever deleted, which nothing here
-- does: the agent stays, ownerless, rather than vanishing with its owner.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TYPE identity_kind AS ENUM ('person', 'agent');

ALTER TABLE identities
  ADD COLUMN kind identity_kind NOT NULL DEFAULT 'person',
  ADD COLUMN owner_identity_id text REFERENCES identities(id) ON DELETE SET NULL,
  ADD CONSTRAINT identities_owner_agent_only_ck
    CHECK (kind = 'agent' OR owner_identity_id IS NULL);
