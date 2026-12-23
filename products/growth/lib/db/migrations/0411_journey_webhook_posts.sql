-- Journeys and stages (round A, A4 DESIGN 4.7 as round A's foundation reworded it): a journey's Webhook step posts
-- through the one destinations table (0340), source 'journey'. Its own columns on destination_posts say which journey,
-- step, pass and contact a post is for: the step's page lists its posts, the step run follows its post, archiving the
-- journey drops what still waits, and erasing the contact deletes their queued post with its body. A pass posts at a
-- step at most once. The step writes them in the same transaction as it queues the post (queuePost knows no area's
-- columns), so they are not held to the source by a check.

ALTER TABLE destination_posts
  ADD COLUMN journey_id text REFERENCES journeys(id),
  ADD COLUMN step_id text,
  ADD COLUMN enrolment_id text REFERENCES journey_enrolments(id),
  ADD COLUMN contact_id text REFERENCES contacts(id) ON DELETE CASCADE;

CREATE UNIQUE INDEX destination_posts_journey_once ON destination_posts (enrolment_id, step_id) WHERE enrolment_id IS NOT NULL;
CREATE INDEX destination_posts_journey_step_idx ON destination_posts (journey_id, step_id, created_at DESC) WHERE journey_id IS NOT NULL;
