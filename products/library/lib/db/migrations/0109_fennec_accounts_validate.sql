-- Library, 0109 (its second file): validates the CHECK 0109_fennec_accounts.sql added `NOT VALID`. In a transaction of
-- its own, so the scan holds only the lock a validation takes, and people go on being added to spaces meanwhile. Every
-- row here has a NULL `via`, which the CHECK allows.
SET LOCAL lock_timeout = '5s';

ALTER TABLE space_members VALIDATE CONSTRAINT space_members_via_check;
