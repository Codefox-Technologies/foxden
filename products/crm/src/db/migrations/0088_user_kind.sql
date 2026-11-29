-- users.kind: a person, or the company's always-on agent.
--
-- Codefox Admin can now provision a non-human principal through the same signed
-- invitation it sends for people (POST /api/admin/members, `kind: "agent"`).
-- An agent never signs in, so Fennec creates its row directly; this column is
-- how the rest of the product tells it apart, so that round-robin assignment,
-- the owner pickers and SSO leave it out.
--
-- Additive and safe on a live database: a NOT NULL column with a constant
-- default is a catalogue change in Postgres 11 and later, not a table rewrite,
-- and every existing row is a person, which is exactly what the default says.

CREATE TYPE user_kind AS ENUM ('person', 'agent');

ALTER TABLE users ADD COLUMN kind user_kind NOT NULL DEFAULT 'person';
