-- 0033_agents: an agent is a Corsac user, and what admins do to one is recorded.
--
-- An agent is a non-human principal Codefox Admin provisions with the signed
-- member invitation (`kind: "agent"`, docs/access-model.md §5b): the
-- organisation's service identity, for one. It never signs in. It holds a
-- `csk_` key a Corsac admin mints for it on Settings → People, and that key
-- reaches its own documents plus the templates shared with the whole
-- organisation (`lib/api/auth.ts`).
--
--   kind           text NOT NULL DEFAULT 'person'  every existing row is a person
--   owner_user_id  text NULL                       the person answerable for an
--                                                  agent, when Admin named one
--                                                  Corsac knows; agents only
--
-- The CHECK holds two of the rules where no code path can skip them, as
-- Library's 0001 does: an agent is always a member (an admin agent would count
-- towards the last-admin guard), and it has no password to sign in with.
ALTER TABLE users ADD COLUMN kind text NOT NULL DEFAULT 'person' CHECK (kind IN ('person', 'agent'));
ALTER TABLE users ADD COLUMN owner_user_id text REFERENCES users(id);
ALTER TABLE users ADD CONSTRAINT users_agent_is_member
  CHECK (kind = 'person' OR (role = 'member' AND password_hash IS NULL));
ALTER TABLE users ADD CONSTRAINT users_owner_only_for_agents
  CHECK (kind = 'agent' OR owner_user_id IS NULL);

-- What an admin, or Codefox Admin, did to a member or a key: an agent made, a
-- key minted for one, documents handed to one. NOT the evidence chain:
-- `audit_events` is hash-linked legal evidence about one document's signing,
-- and none of these are evidence about a signing.
--
--   actor_user_id  NULL when Codefox Admin did it (no Corsac user clicked);
--                  plain text, not a foreign key: a record names who it was
--                  about, it does not hold them in place.
CREATE TABLE admin_events (
  id             text PRIMARY KEY,
  actor_user_id  text,
  action         text NOT NULL,
  subject_id     text NOT NULL,
  detail         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX admin_events_subject_idx ON admin_events (subject_id);
