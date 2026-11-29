-- Library, 0042: the suite's documents filed here (docs/2026-11-03-library-document-home.md). Every product
-- files what it makes or receives through one door, `/api/suite/documents`, on
-- `@codefox/shared/contracts/library-filing.ts` (lib/integrations/suite/filing.ts).
--
-- 1. **A product's own space.** Each product that files has at most one space per organisation, linked by
--    `spaces.suite_app` (`corsac`, `fennec`, …). It is a team space readable by admins (`admins`), never wider
--    than a filed document was where it came from; its managers may widen it. It has no creator and comes in
--    through its own door, `suite`, managed by the person an admin chose under Settings, Fennec, else the
--    organisation's oldest active admin (the rule client spaces already follow, 0022).
-- 2. **The ledger of versions filed**, one row per (organisation, source, document, version), written in the
--    transaction that makes the version, so a filing asked for again gets the same page back and nothing twice.
--    The page itself is found by `pages.import_key` = `<source>:<document id>`, the key Fennec's move already
--    uses (0022), so a Fennec document moved in earlier gets its next version on the same page.

ALTER TABLE spaces ADD COLUMN suite_app text;
ALTER TABLE spaces ADD CONSTRAINT spaces_suite_app_shape CHECK (suite_app IS NULL OR suite_app ~ '^[a-z]{2,30}$');
CREATE UNIQUE INDEX spaces_suite_app_idx ON spaces (organisation_id, suite_app) WHERE suite_app IS NOT NULL;

ALTER TABLE spaces DROP CONSTRAINT spaces_created_channel_check;
ALTER TABLE spaces ADD CONSTRAINT spaces_created_channel_check CHECK (created_channel IN ('editor','mcp','import','fennec','suite'));
ALTER TABLE spaces ADD CONSTRAINT spaces_suite_made_team CHECK (created_channel <> 'suite' OR (kind = 'team' AND created_by IS NULL AND suite_app IS NOT NULL));

CREATE TABLE suite_filings (
  organisation_id  text NOT NULL REFERENCES organisations(id),
  source           text NOT NULL CHECK (source ~ '^[a-z]{2,30}$'),
  document_id      text NOT NULL,
  version          integer NOT NULL CHECK (version >= 1),
  page_id          text NOT NULL,
  filed_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, source, document_id, version),
  FOREIGN KEY (organisation_id, page_id) REFERENCES pages (organisation_id, id)
);
