-- Library, 0084 (its second file): validates the `brain_runs` CHECK 0084_brain_moments.sql added `NOT VALID`. In a
-- transaction of its own, so the scan holds only the lock a validation takes (writes to the run log go on), never the
-- exclusive one the DROP before it took. Every row is one 0081's CHECK held to five values, all of them still allowed.

ALTER TABLE brain_runs VALIDATE CONSTRAINT brain_runs_capability_check;
