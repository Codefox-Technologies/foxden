-- Library, 0073: a version sent outside Library (7 Nov 2026; design §6.4 "Sent means signed off"; lib/history/sent-outside.ts).
-- Rooms and pinned shares record their own sends. A deck emailed from someone's own mail, handed over in a meeting or
-- sent before Library existed left no trace, so a person records it: on History ("Record as sent") or over MCP
-- (`record_sent`, a person's key only: an agent never signs off). Additive and self-contained: one new table, and no
-- row anywhere is rewritten.
--
-- - `sent_on`: the day it went, as the person says it (a date, not a time: nobody remembers the minute).
-- - `note`: how it went, in a few words ("By email, from Bastian"); never an address, which the write path refuses.
-- - `how`: where it was recorded, `screen` or `mcp` (a person's own Claude records as the person, so `how` tells them apart).
-- - A mistaken record is withdrawn, never deleted (`withdrawn_at`, `withdrawn_by`, set together). One live record per
--   version and day: recording the same send twice answers the first.

CREATE TABLE outside_sends (
  id              text PRIMARY KEY,                                        -- osd_
  organisation_id text NOT NULL,
  page_id         text NOT NULL,
  version_id      text NOT NULL,
  sent_on         date NOT NULL CHECK (sent_on >= DATE '2000-01-01'),
  note            text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 140),
  how             text NOT NULL CHECK (how IN ('screen', 'mcp')),
  recorded_by     text NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT now(),
  withdrawn_at    timestamptz,
  withdrawn_by    text,
  -- Written for NULL on purpose: each side is an IS NULL, which is never NULL itself.
  CONSTRAINT outside_sends_withdrawn_together CHECK ((withdrawn_at IS NULL) = (withdrawn_by IS NULL)),
  UNIQUE (organisation_id, id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, recorded_by) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, withdrawn_by) REFERENCES users (organisation_id, id)
);

CREATE UNIQUE INDEX outside_sends_one_a_day ON outside_sends (organisation_id, version_id, sent_on) WHERE withdrawn_at IS NULL;
CREATE INDEX outside_sends_page ON outside_sends (organisation_id, page_id);
