-- A leaver's own places at the posting services are removed only on a second look (the services review's last read,
-- N3's Low): the daily check that first finds the person refused and gone from Admin's people feed notes the time here,
-- and the places are removed by a check at least seven days later that finds them gone still. A check that finds them
-- back lets the note go, so a later leaving starts its seven days again.
ALTER TABLE social_person_places ADD COLUMN gone_seen_at timestamptz;
