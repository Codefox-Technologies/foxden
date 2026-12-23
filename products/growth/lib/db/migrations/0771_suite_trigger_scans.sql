-- Journeys that start from the suite (lib/journeys/engine/scan.ts): a journey started by a call wrapped up in Cape reads
-- the call steps outreach closed on Cape's word, and one started by a release signed in Corsac reads the releases
-- signed, each minute, from where it last read. Both by when Growth heard it, then the row's own id.
CREATE INDEX enrolment_steps_calls_wrapped_idx ON enrolment_steps (done_at, id) WHERE kind = 'call' AND state = 'done' AND done_via = 'system';
CREATE INDEX testimonial_releases_signed_idx ON testimonial_releases (finished_at, id) WHERE state = 'signed';
