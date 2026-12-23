-- 0068_switch_off_mark: where the access feed stood when products began switching a removed person off.
--
-- From this build a suspension, a deletion or a removed level switches the person off inside each product (no
-- mailbox read, no leads handed to them, no booking link). That must not reach back: somebody suspended or removed
-- before this build is left exactly as they are in every product until an Owner looks at the list on People,
-- "Removed earlier", and says so. The feed sends this position with every page, and a product acts only on a
-- removal written after it. An Owner's word on that list writes the removal again, after the mark.
--
-- One row, written once: the highest position at the moment this runs (0 on a new server, where nobody was removed
-- earlier). Nothing is changed or deleted in any other table.
CREATE TABLE feed_marks (
  key text PRIMARY KEY,
  cursor bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO feed_marks (key, cursor)
SELECT 'switch_off_after', coalesce(max(cursor), 0) FROM access_events;
