-- Library, 0065: the brain's listener (build phase release 7, B2; docs/brain.md). A call Arctic shared with the
-- whole organisation becomes a page in its client's space, linked to the deal. Self-contained and additive: two new
-- tables, referencing organisations and spaces; nothing existing changes.
--
-- 1. `brain_calls`: one row per Arctic meeting Library heard of, by Arctic's meeting id. `payload` is what the page
--    is made from: the title, the start, the length, who attended, the summary (its short version, decisions, action
--    items and topics), Arctic's written notes, and the link back to the call. **Never the transcript or its timed
--    lines**: they stay in Arctic, and the receiver drops them if a sender sends them anyway. `emitted_at` is
--    Arctic's, so an event older than what is held changes nothing. A call Arctic deleted, or stopped sharing with
--    the organisation, is `withdrawn` and holds no payload: the row stays only so a late, older event cannot bring it
--    back. A call with no client to go to waits (`waiting`) until `forget_at`, and is then deleted.
-- 2. `brain_call_pages`: where a call was filed, one row per client space: the Fennec company and deal it was placed
--    with, the page (or, where the space's type lets AI only suggest, the proposed page waiting for a person), and the
--    version the brain last wrote, which a later push is merged against so a person's own lines are kept.

CREATE TABLE brain_calls (
  organisation_id  text NOT NULL REFERENCES organisations (id) ON DELETE CASCADE,
  meeting_id       text NOT NULL CHECK (length(meeting_id) BETWEEN 1 AND 120),
  status           text NOT NULL CHECK (status IN ('waiting','placed','withdrawn')),
  payload          jsonb CHECK (payload IS NULL OR jsonb_typeof(payload) = 'object'),
  content_hash     text CHECK (content_hash IS NULL OR content_hash ~ '^[0-9a-f]{64}$'),
  -- Why a waiting call is waiting, as a code (no Fennec, no client, no identity yet...).
  waiting_for      text CHECK (waiting_for IS NULL OR waiting_for ~ '^[a-z][a-z0-9-]{0,39}$'),
  emitted_at       timestamptz NOT NULL,
  received_at      timestamptz NOT NULL DEFAULT now(),
  place_after      timestamptz,
  forget_at        timestamptz,
  PRIMARY KEY (organisation_id, meeting_id),
  -- Each side is true or false: status is never NULL.
  CONSTRAINT brain_calls_withdrawn_holds_nothing CHECK ((status = 'withdrawn') = (payload IS NULL)),
  CONSTRAINT brain_calls_waiting_is_forgotten CHECK ((status = 'waiting') = (forget_at IS NOT NULL))
);
CREATE INDEX brain_calls_waiting_idx ON brain_calls (place_after) WHERE status = 'waiting';

CREATE TABLE brain_call_pages (
  organisation_id   text NOT NULL,
  meeting_id        text NOT NULL,
  space_id          text NOT NULL,
  company_id        text NOT NULL CHECK (length(company_id) BETWEEN 1 AND 120),
  deal_id           text CHECK (deal_id IS NULL OR length(deal_id) BETWEEN 1 AND 120),
  -- Ids only, kept after the page is gone, so no foreign key.
  page_id           text,
  page_proposal_id  text,
  filed_version     integer CHECK (filed_version IS NULL OR filed_version >= 1),
  filed_hash        text CHECK (filed_hash IS NULL OR filed_hash ~ '^[0-9a-f]{64}$'),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, meeting_id, space_id),
  FOREIGN KEY (organisation_id, meeting_id) REFERENCES brain_calls (organisation_id, meeting_id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, space_id) REFERENCES spaces (organisation_id, id) ON DELETE CASCADE
);
