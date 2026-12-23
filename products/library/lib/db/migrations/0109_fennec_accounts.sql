-- Library, 0109: whoever owns a client in Fennec edits its space here, without somebody granting it by hand.
--
-- Fennec says who works on each account: the owner of the company, and of its deals that are not lost
-- (`fennec.account.people`, packages/shared/src/contracts/library-fennec.ts). Two things keep it:
--
-- 1. **fennec_accounts**: what Fennec last said, whole, per company. Kept for a company with no space yet, so a space
--    made or linked later has its people at once; it names no company and offers no space.
-- 2. **space_members.via**: NULL for a right a person gave, as every row was; 'fennec' for one that follows
--    fennec_accounts (lib/integrations/fennec/accounts.ts writes and removes those rows, and no other). Such a row is
--    always the edit right, never manage: a space's managers stay the people someone chose.
--
-- Additive. No existing row changes: a right given by hand stays given by hand, whoever owns the client. The column is
-- added without a rewrite and its CHECK without a scan; 0109_fennec_accounts_validate.sql checks the rows here.
SET LOCAL lock_timeout = '5s';

CREATE TABLE fennec_accounts (
  organisation_id  text NOT NULL REFERENCES organisations(id),
  company_id       text NOT NULL,
  people           text[] NOT NULL,       -- addresses, lowercased
  said_at          timestamptz NOT NULL,  -- the emittedAt of the message that said so
  PRIMARY KEY (organisation_id, company_id)
);

ALTER TABLE space_members ADD COLUMN via text;
ALTER TABLE space_members ADD CONSTRAINT space_members_via_check CHECK (via IS NULL OR (via = 'fennec' AND space_right = 'edit')) NOT VALID;
