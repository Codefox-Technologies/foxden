-- Social video (review L7): two states between an upload and the library. An upload being read for what it is
-- ('checking') takes no part any more, and the read waits for any part still being written, so no part changes under
-- the read. A video being removed ('removing') keeps its row until every part of it is gone from the store, so a part
-- the store did not delete is tried again by the daily sweep, never left behind with no row to name it.
ALTER TABLE videos DROP CONSTRAINT videos_state_check;
ALTER TABLE videos ADD CONSTRAINT videos_state_check CHECK (state IN ('uploading', 'checking', 'ready', 'removing'));
DROP INDEX videos_open_idx;
CREATE INDEX videos_open_idx ON videos (expires_at) WHERE state <> 'ready';
