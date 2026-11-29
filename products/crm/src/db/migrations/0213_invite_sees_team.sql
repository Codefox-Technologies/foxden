-- A manager invited from Codefox Admin (FNC-497): Admin's Fennec roles are
-- admin, manager and member, and a manager is Fennec's member who sees the
-- team (`users.sees_team`, 0206). An invitation decides the role before the
-- first sign-in, so it carries the permission too, and `claimInviteForEmail`
-- hands both to the new account.
--
-- Every live invitation was made without it, so false changes nobody. A
-- constant default adds the column without rewriting the table. To undo on a
-- test database: ALTER TABLE user_invites DROP COLUMN sees_team; production
-- rolls back the image instead.
SET LOCAL lock_timeout = '5s';

ALTER TABLE user_invites ADD COLUMN sees_team boolean NOT NULL DEFAULT false;
