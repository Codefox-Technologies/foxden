-- 0014_contacts: the sender's address book.
--
-- Every person a sender puts on a document is worth remembering: the second
-- NDA to the same counterparty shouldn't need the email retyped. A contact is
-- derived data — recipients remain the record of who was actually sent what —
-- so this table can be rebuilt or emptied without touching evidence.
--
-- Scoped to the owner, not the instance: one member's counterparties are not
-- the whole org's directory. ON DELETE CASCADE follows users, and a user is
-- never deleted (0010) — the cascade is belt-and-braces.
CREATE TABLE contacts (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name text NOT NULL,
  email text NOT NULL,
  use_count integer NOT NULL DEFAULT 1,
  last_used_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The upsert on add is idempotent because of this index. Addresses are stored
-- already lower-cased (see lib/documents/contacts.ts), so a plain composite
-- index — not an expression one — is what the writer can target: "Ada@x.com"
-- and "ada@x.com" arrive as the same key.
CREATE UNIQUE INDEX contacts_owner_email_idx ON contacts (owner_id, email);
