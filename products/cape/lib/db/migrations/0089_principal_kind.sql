-- 0089_principal_kind: a Cape user is a person or an agent (docs/access-model.md §5b).
--
-- An agent here is a non-human principal Codefox Admin provisions with the signed member invitation
-- (`kind: "agent"`, POST /api/admin/members). Unrelated to Cape's call-centre "agent" role (telephony): this column
-- is the principal kind, person | agent. An agent never signs in; it reaches Cape through the `codefox` suite
-- gateway, with the member-level authority of the lowest role (the call-centre agent).
--
--   kind  text NOT NULL DEFAULT 'person'  every existing row is a person
--
-- The CHECK holds the rules where no code path can skip them: an agent is a member, never a team lead (a lead is
-- management), and has no password to sign in with. Additive only.
ALTER TABLE users ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'person';
ALTER TABLE users ADD CONSTRAINT users_kind_check CHECK (kind IN ('person', 'agent'));
ALTER TABLE users ADD CONSTRAINT users_agent_is_plain_member
  CHECK (kind = 'person' OR (role = 'member' AND NOT team_lead AND password_hash IS NULL));
