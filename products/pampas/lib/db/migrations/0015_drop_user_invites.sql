-- 0015_drop_user_invites: the table 0001 copied from Corsac's chassis and
-- nothing ever used.
--
-- Pampas has no invitation flow: no route, action, page or job reads or
-- writes `user_invites`, and it never gained the `role` column the other
-- products' invitations carry. Accounts arrive through /setup, a committed
-- seed (`scripts/provision-admin.ts`) or SSO. A table that looks like an
-- invitation system but is not one invites somebody to build on it, so it goes.
-- No code has ever inserted a row, so nothing is lost.
drop table if exists user_invites;
