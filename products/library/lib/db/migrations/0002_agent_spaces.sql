-- Library, 0002: agents that make spaces (founder, 30 Oct 2026). An agent often creates spaces and
-- fills them (a decks agent saving each client's decks in a space of its own), so:
--
-- 1. An agent may name its accountable person, `users.owner_user_id` (docs/access-model.md §5b: the
--    owner answers for the agent and gets nothing extra from it). A person never has one.
-- 2. A space records who made it and through which door. A NULL `created_by` is the system (a
--    personal space made at first sign-in, the Suite guide mirror, §5.7); an MCP call is always
--    someone's. The channel has no default: every insert says which it was.
-- 3. `ai_writes_directly` (§8.3): off unless a space's managers switch it on. Library switches it on
--    for a space created through MCP.
--
-- An agent may hold `manage` in a space: nothing here ties a right to a kind of user. That a space
-- keeps at least one human manager is the shared access helpers' rule, checked in code under the
-- space's lock, not a constraint.

ALTER TABLE users ADD COLUMN owner_user_id text;
ALTER TABLE users
  ADD CONSTRAINT users_owner_fk FOREIGN KEY (organisation_id, owner_user_id) REFERENCES users (organisation_id, id),
  ADD CONSTRAINT users_owner_only_for_agents CHECK (owner_user_id IS NULL OR (kind = 'agent' AND owner_user_id <> id));

ALTER TABLE spaces ADD COLUMN created_by text;
ALTER TABLE spaces ADD COLUMN created_channel text NOT NULL DEFAULT 'editor';
ALTER TABLE spaces ALTER COLUMN created_channel DROP DEFAULT;
ALTER TABLE spaces ADD COLUMN ai_writes_directly boolean NOT NULL DEFAULT false;
ALTER TABLE spaces
  ADD CONSTRAINT spaces_created_by_fk FOREIGN KEY (organisation_id, created_by) REFERENCES users (organisation_id, id),
  ADD CONSTRAINT spaces_created_channel_check CHECK (created_channel IN ('editor','mcp','import')),
  ADD CONSTRAINT spaces_mcp_has_creator CHECK (created_channel <> 'mcp' OR created_by IS NOT NULL);
