-- What a Lusha prospect needs before it is ready to import is the team's
-- (INT-09; Corwin, 26 Oct, Day 8). prospect_ready_when names it: a mobile, a
-- work email, either (the product default for a fresh install) or both. The
-- candidates Prospect from Lusha ticks after a search, and what an agent's
-- prospect_import (onlyIfReady) and lusha_person_lookup (importIfReady) hold
-- back, follow it.
--
-- Until now every instance held to Bastian's rule (20 Oct: "If there is no
-- mobile number you can find, it doesn't go into Fennec"): a mobile that is
-- not do-not-call and a work email. So the running instances keep it, written
-- as data under "a brand exists" (Decision 10: a value that keeps what any
-- running instance already does); an instance that set its own keeps it.
--
-- To undo on a test database: DELETE FROM app_settings WHERE key =
-- 'prospect_ready_when'. Production rolls back the image.
INSERT INTO app_settings (key, value)
SELECT 'prospect_ready_when', 'both'
WHERE EXISTS (SELECT 1 FROM brands)
ON CONFLICT (key) DO NOTHING;
