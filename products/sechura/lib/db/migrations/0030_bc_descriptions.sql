-- Sechura Work — 0030 (lane BC, configure in place): descriptions people write
-- on a column (shown as the header's tooltip) and on a board (under its title).
-- Configuration like the names beside them: written only through change sets
-- (update_field / update_board), carried in the config model, so each edit is
-- in history and rolls back.

ALTER TABLE field ADD COLUMN description text CHECK (description IS NULL OR length(description) <= 500);
ALTER TABLE board ADD COLUMN description text CHECK (description IS NULL OR length(description) <= 2000);
