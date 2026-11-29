-- A manager (PLAT-07; Corwin, 26 Oct): a member an admin lets see the team's
-- numbers and records without changing the setup. Roles are the suite's
-- (`admin | member`, @codefox/shared/access and its parity test), so this is
-- not a third role but a Fennec-only permission on the person, as Cape keeps
-- `team_lead` on a member (its migration 0014). Set on Settings > People.
--
-- Everyone starts without it, so nobody sees more than they did. A constant
-- default adds the column without rewriting the table. To undo on a test
-- database: ALTER TABLE users DROP COLUMN sees_team; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE users ADD COLUMN sees_team boolean NOT NULL DEFAULT false;
