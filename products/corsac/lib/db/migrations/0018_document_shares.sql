-- 0018_document_shares: share one document with one person, by email.
--
-- Orthogonal to the sharing ladder (0015). The ladder governs BYSTANDERS —
-- which rung of the org can see a document without being named on it. A share
-- names one address explicitly and grants it VIEW access to exactly one
-- document, regardless of the document's rung. It is how an owner hands a
-- specific outsider (or a colleague the rung would not reach) a read of one
-- contract without moving the whole document to `org`.
--
-- Distinct from `recipients`, too: a recipient is a COUNTERPARTY who signs and
-- reaches the ceremony through a signing token. A share is a READER — it makes
-- the document appear on that person's dashboard and lets them open it, but it
-- never mints a token and never lets them sign. Signers and shares stay two
-- different tables on purpose.
--
-- Derived, not evidence: like the address book (0014), this table can be
-- emptied or rebuilt without touching the audit chain. It is deliberately NOT
-- recorded in the document's hash-linked events (parity with visibility, 0015)
-- — who could read a dashboard row is not evidence about the signing ceremony.
CREATE TABLE document_shares (
  id          text PRIMARY KEY,
  document_id text NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  email       text NOT NULL,
  created_by  text NOT NULL REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- One share per (document, address). Case-insensitive via lower(email) so
-- "Ada@x.com" and "ada@x.com" are the same grant — the writer relies on this
-- to make re-sharing idempotent (ON CONFLICT DO NOTHING against this index).
-- An expression index, not a plain composite, because emails are stored as the
-- caller supplied them rather than pre-folded like the address book's are.
CREATE UNIQUE INDEX document_shares_doc_email_uniq ON document_shares (document_id, lower(email));

-- The list query's access arm asks "which documents is THIS address shared
-- into"; the dashboard read matches on the viewer's email, case-insensitively.
CREATE INDEX document_shares_email_idx ON document_shares (lower(email));
