-- 0016_users_kind: agents (docs/access-model.md section 5b).
--
-- An agent is a non-human principal made by Codefox Admin's signed member
-- invitation (POST /api/admin/members). It is a `users` row with
-- kind = 'agent': always a member, no password, never signs in, reached only
-- through the codefox suite MCP gateway. Every row that exists today is a
-- person.
--
-- Additive only: one column with a default, so no existing row or query
-- changes. Never edit an applied migration; add a new file instead.
ALTER TABLE users ADD COLUMN kind text NOT NULL DEFAULT 'person';
ALTER TABLE users ADD CONSTRAINT users_kind_check CHECK (kind IN ('person', 'agent'));
