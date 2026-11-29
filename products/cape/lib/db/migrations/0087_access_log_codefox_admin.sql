-- Cape Calls, 0087: Codefox Admin as the author of a people change (`PEOPLE_MANAGED_BY=admin`).
--
-- With PEOPLE_MANAGED_BY=admin, the role Codefox Admin grants becomes a person's Cape role at each Codefox sign-in and
-- on the engine's periodic fold, and a person Cape deactivated is switched back on by a grant given since
-- (`lib/admin/people-from-admin.ts`). Those changes go through the same service as Admin → Users, so each still writes
-- its `admin.user.update` row; but no Cape user made it. 0062 already lets a row name another product instead of a
-- user (`app`, Fennec playing a recording); this adds Codefox Admin to the products a row may name. Nothing existing
-- changes.

ALTER TABLE access_log DROP CONSTRAINT access_log_app_known;
ALTER TABLE access_log ADD CONSTRAINT access_log_app_known CHECK (app IS NULL OR app IN ('fennec', 'codefox-admin'));
