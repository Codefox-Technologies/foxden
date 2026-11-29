-- Library, 0081: the brain's overview page (H6; docs/brain.md, "Overview pages"). A fifth part of the brain, `page`,
-- which keeps one page per space of a type for one outside party saying where things stand there. Additive: three
-- CHECKs widened, and one row written per organisation that would otherwise switch the new part on.
--
-- 1. `brain_settings.capability`, `brain_space_settings.capability` and `brain_runs.capability` take `page`: exactly
--    the four values 0064 listed, and `page`. A later part widens them again with every value listed here.
-- 2. `brain_runs` can be large (a run log kept for each organisation's `run_log_days`), so its CHECK is added
--    `NOT VALID` here, which checks every new row at once and scans nothing, and validated in its own file and
--    transaction (0081_brain_page_validate.sql): a validation takes only a lock that lets writes go on, where in this
--    transaction it would scan under the exclusive lock the DROP takes. The two settings tables are an organisation's
--    few rows each, and are widened in place.
-- 3. **An upgrade switches nothing on** (ruling D4; docs/brain.md, "For a part built on it later"). An organisation
--    made after 0064 has `brain_on_by_default` true, so a part with no row of its own is on there: each such
--    organisation already here gets its own `page` row, off, so the new part waits for an admin there too. An
--    organisation from before 0064 (NULL) reads every part as off already and gets no row. One made from here on (a
--    fresh install's) has no row, and the part is on, as every other part is.

ALTER TABLE brain_settings DROP CONSTRAINT brain_settings_capability_check;
ALTER TABLE brain_settings ADD CONSTRAINT brain_settings_capability_check CHECK (capability IN ('listen','followup','brief','garden','page'));
ALTER TABLE brain_space_settings DROP CONSTRAINT brain_space_settings_capability_check;
ALTER TABLE brain_space_settings ADD CONSTRAINT brain_space_settings_capability_check CHECK (capability IN ('listen','followup','brief','garden','page'));
ALTER TABLE brain_runs DROP CONSTRAINT brain_runs_capability_check;
ALTER TABLE brain_runs ADD CONSTRAINT brain_runs_capability_check CHECK (capability IN ('listen','followup','brief','garden','page')) NOT VALID;

INSERT INTO brain_settings (organisation_id, capability, enabled)
SELECT id, 'page', false FROM organisations WHERE brain_on_by_default IS TRUE
ON CONFLICT (organisation_id, capability) DO NOTHING;
