-- 0003_acquisition_concurrency: replayable leases and one global source run.

ALTER TABLE acquisition_runs ADD COLUMN lease_request_key text;
UPDATE acquisition_runs SET lease_request_key = 'legacy:' || id WHERE lease_request_key IS NULL;
ALTER TABLE acquisition_runs ALTER COLUMN lease_request_key SET NOT NULL;
CREATE UNIQUE INDEX acquisition_runs_lease_request_key_uq ON acquisition_runs(lease_request_key);
CREATE UNIQUE INDEX acquisition_runs_single_active_uq ON acquisition_runs(status) WHERE status = 'running';
