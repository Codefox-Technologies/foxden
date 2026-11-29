-- Library, 0022: the Fennec link (docs/2026-10-30-library-design.md §8.6 and §14; phase 2). With
-- Fennec set to keep its client documents in Library, Fennec tells Library about its companies and
-- moves its documents in, on `@codefox/shared/contracts/library-fennec.ts` (lib/integrations/fennec/).
--
-- A company's client space is still `spaces.fennec_company_id` (0004), at most one per company. What
-- this adds is what the link needs around it:
--
-- 1. **The events already seen**, by Fennec's own event id, so a resent event is absorbed.
-- 2. **Who manages a space Fennec's events make.** Such a space has no creator, so an admin picks its
--    manager (Settings, Fennec): one active person per organisation, NULL for the organisation's
--    oldest active admin. A space Fennec makes comes in through its own door, `fennec`.
-- 3. **What Library last heard of each company**: its name and when Fennec sent it, so a late event
--    never puts an older name back, and the note Library writes when Fennec merges the company away
--    or deletes it (its space is unlinked then, and the note says why).
-- 4. **The ledger of documents moved in**, one row per Fennec document, written in the transaction
--    that makes its page, so a move asked for again gets the same page back and nothing twice.

ALTER TABLE spaces DROP CONSTRAINT spaces_created_channel_check;
ALTER TABLE spaces ADD CONSTRAINT spaces_created_channel_check CHECK (created_channel IN ('editor','mcp','import','fennec'));
ALTER TABLE spaces ADD CONSTRAINT spaces_fennec_made_client CHECK (created_channel <> 'fennec' OR (kind = 'client' AND created_by IS NULL));

CREATE TABLE fennec_events_seen (
  organisation_id  text NOT NULL REFERENCES organisations(id),
  event_id         text NOT NULL,
  type             text NOT NULL,
  received_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, event_id)
);

CREATE TABLE fennec_settings (
  organisation_id     text PRIMARY KEY REFERENCES organisations(id),
  default_manager_id  text,
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, default_manager_id) REFERENCES users (organisation_id, id),
  FOREIGN KEY (organisation_id, updated_by) REFERENCES users (organisation_id, id)
);

CREATE TABLE fennec_companies (
  organisation_id  text NOT NULL REFERENCES organisations(id),
  company_id       text NOT NULL,
  name             text NOT NULL,
  named_at         timestamptz NOT NULL,                         -- the emittedAt of the event that named it
  ended_at         timestamptz,                                  -- merged away or deleted in Fennec
  note             text,                                         -- what Library wrote then
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, company_id),
  CONSTRAINT fennec_companies_ended_has_note CHECK ((ended_at IS NULL) = (note IS NULL))
);

CREATE TABLE fennec_documents (
  organisation_id  text NOT NULL,
  document_id      text NOT NULL,
  page_id          text NOT NULL,
  versions         integer NOT NULL CHECK (versions >= 1),
  moved_by         text,
  moved_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, document_id),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id),
  FOREIGN KEY (organisation_id, moved_by) REFERENCES users (organisation_id, id)
);
