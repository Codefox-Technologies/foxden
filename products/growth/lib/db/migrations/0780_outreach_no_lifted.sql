-- lifted: a manager took the person off the do-not-mail list by hand, which takes back their No to the one ask with it.
-- The newest row per person and channel is the state, so a No they say after it stands.
ALTER TABLE channel_permissions DROP CONSTRAINT channel_permissions_state_check;
ALTER TABLE channel_permissions ADD CONSTRAINT channel_permissions_state_check CHECK (state IN ('granted', 'withdrawn', 'refused', 'lifted'));
