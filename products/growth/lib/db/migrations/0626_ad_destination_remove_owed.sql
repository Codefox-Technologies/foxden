-- A destination whose list could not be deleted because its key or sign-in was refused (the ads review's last read,
-- F3): it is not forgotten. The removal is owed from this moment, and is tried again under a sign-in that stands, as a
-- person's own removals are.
ALTER TABLE ad_audience_destinations ADD COLUMN remove_owed_at timestamptz;
