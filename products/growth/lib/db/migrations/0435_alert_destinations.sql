-- Listening's alerts posted to Slack, Teams and webhooks (round A, the small wins, step 10): the destinations each
-- alert rule also posts in (both cascade: a rule deleted or a destination removed takes its rows), and each alert
-- waiting for its destination's next post, at most a minute (one post a minute per destination, ten alerts at most).
CREATE TABLE alert_rule_destinations (
  rule_id text NOT NULL REFERENCES alert_rules(id) ON DELETE CASCADE,
  destination_id text NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  PRIMARY KEY (rule_id, destination_id)
);
CREATE INDEX alert_rule_destinations_destination_idx ON alert_rule_destinations (destination_id);

CREATE TABLE alert_posts (
  firing_id text NOT NULL REFERENCES alert_firings(id) ON DELETE CASCADE,
  destination_id text NOT NULL REFERENCES destinations(id) ON DELETE CASCADE,
  queued_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (firing_id, destination_id)
);
CREATE INDEX alert_posts_destination_idx ON alert_posts (destination_id, queued_at);
