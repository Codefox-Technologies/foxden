-- Lane PAR-REMIND (gaps-spec §16): browser push, turned on per device.
--
-- `push_subscription`: one browser a person turned push on in (the address its push service gave
-- it; nothing else of the browser's is kept, since a push here carries no content: lib/push/vapid.ts).
-- Only a browser push service's address is ever kept (lib/push/config.ts). A browser that another
-- person signs in to and turns push on in becomes theirs. Never in the workspace file.
--
-- `push_record_state`: when a person was last pushed about a record, so that a burst of activity on
-- one record is one push per five minutes (lib/push/send.ts).
--
-- `notification.pushed_at`: when an entry was told in a push. A woken service worker shows what was
-- pushed in the last hour and is still unread (lib/push/pending.ts). NULL for everything before.
--
-- Cost: two new, empty tables; one nullable column (catalogue only). Constant time.

CREATE TABLE push_subscription (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  principal_id  uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  endpoint      text NOT NULL UNIQUE CHECK (char_length(endpoint) BETWEEN 1 AND 1000),
  label         text CHECK (label IS NULL OR char_length(label) <= 80),
  failures      integer NOT NULL DEFAULT 0 CHECK (failures >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  checked_at    timestamptz,
  last_sent_at  timestamptz
);
CREATE INDEX push_subscription_principal_idx ON push_subscription (principal_id);
ALTER TABLE push_subscription ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON push_subscription TO wl_app USING (true) WITH CHECK (true);

CREATE TABLE push_record_state (
  principal_id    uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  record_id       uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  last_pushed_at  timestamptz NOT NULL,
  PRIMARY KEY (principal_id, record_id)
);
ALTER TABLE push_record_state ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON push_record_state TO wl_app USING (true) WITH CHECK (true);

ALTER TABLE notification ADD COLUMN pushed_at timestamptz;
