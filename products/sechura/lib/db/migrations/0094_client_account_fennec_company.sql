-- Sechura Work, 0094: a client account's company in Fennec.
--
-- `client_account.fennec_company_id`: the id of the company in Fennec, the suite's CRM, that this
-- client account is (lib/fennec). Set and cleared by a manager on the account's page, in the app,
-- recently signed in, and never by a machine channel. Only the id is kept: the company's name and
-- details stay Fennec's and are read from it as the page opens, so nothing is edited twice. Fennec's
-- company and deal pages ask for the open records of the account holding their company's id
-- (`/api/integrations/fennec/work`), which is why one company is one account: the unique index
-- below, per workspace. Archived accounts keep their link (restoring one restores it), and so keep
-- their place in the index.
--
-- The portal reads nothing of it: `wl_portal` holds no grant on `client_account`, and the portal
-- projection does not carry the column.
--
-- The link stays on this install: neither the workspace file nor a portable archive carries it
-- (lib/clients/section.ts, lib/portable/ports.ts), because the id names a company in the Fennec
-- this install is paired with. After a move, a manager links each account again.
--
-- Cost: one nullable column (catalogue only) and one partial index over the rows that have a value,
-- none on any install today.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

ALTER TABLE client_account ADD COLUMN fennec_company_id text;
ALTER TABLE client_account ADD CONSTRAINT client_account_fennec_company_shape
  CHECK (fennec_company_id IS NULL OR fennec_company_id ~ '^[A-Za-z0-9_.:-]{1,120}$');
CREATE UNIQUE INDEX client_account_fennec_company_idx ON client_account (workspace_id, fennec_company_id)
  WHERE fennec_company_id IS NOT NULL;
