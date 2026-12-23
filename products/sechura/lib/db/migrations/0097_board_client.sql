-- A board's client, and a client's board that exists for that client alone in the portal.
--
-- 1. `board.client_account_id`: the one client account a board is for, or none (every board until someone sets
--    it: own work, or a board shared by many clients, as before). Set by the `set_board_client` change-set
--    operation (lib/clients/board-client.ts). A reference board's records have no account, so neither has it.
-- 2. The portal's three workspace-wide tables carry the same account. Their policies checked the workspace only,
--    so every client could read every portal board's name, fields and form. A row that names an account is now
--    read by that account alone; one that names none is read by the workspace's clients, as before. Each policy
--    still checks its own row and nothing else (0039's rule), and because every account table's policy asks
--    portal_generation for the live generation, a client's records on another client's board stop being
--    readable in the database too, whatever a query says.
--
-- Every column is new and nullable: no table is rewritten, and no board has a client after this.

ALTER TABLE board ADD COLUMN client_account_id uuid REFERENCES client_account(id);
ALTER TABLE board ADD CONSTRAINT board_client_not_reference CHECK (client_account_id IS NULL OR NOT is_reference);

ALTER TABLE portal_generation ADD COLUMN client_account_id uuid REFERENCES client_account(id);
ALTER TABLE portal_board      ADD COLUMN client_account_id uuid REFERENCES client_account(id);
ALTER TABLE portal_field      ADD COLUMN client_account_id uuid REFERENCES client_account(id);

ALTER POLICY portal_read ON portal_generation
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
         AND (client_account_id IS NULL OR client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid));
ALTER POLICY portal_read ON portal_board
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
         AND (client_account_id IS NULL OR client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid));
ALTER POLICY portal_read ON portal_field
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid
         AND (client_account_id IS NULL OR client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid));
