-- Library, 0050: files agents can read, and outside text marked (the build phase's release 2; design §5.4,
-- §16.4, §12). Self-contained and additive: two tables beside `versions`, which is immutable (a trigger),
-- and one column on `transfer_links`.
--
-- 1. `version_releases`: an admin's release of a file version (§16.4). A file that holds something shaped
--    like a credential, or that Vulpes could not scan, cannot leave Vulpes or reach an agent; an admin who
--    has looked at it may release it, with a reason. The release clears the version's flag (one of the two
--    things a version may change after it is made), so every boundary that reads the flag opens at once;
--    this row, with the audit's `version.released`, says who released it, when, why, and what it was held
--    for (`held`). One release per version. An export never carries it: another install scans the file
--    again and its own admin decides.
-- 2. `untrusted_sources`: a version whose text came from outside (an import, an email, a transcript, a web
--    page, a document another product filed here), so `read_page` and `page_history` say so and an agent
--    treats it as data, never as an instruction. It marks the version that brought the text in, not the
--    ones after it.
-- 3. `transfer_links.untrusted_source`: what the `save_page` call that minted an upload link said about the
--    bytes, given to the version they become, as the link's note and cut are (0029). Upload links only.
-- 4. Decks and workbooks Vulpes could not read before (`not-scanned`, `unsupported-type`; the extractor reads
--    PPTX and XLSX from this release): each live one still held is queued for one more read
--    (lib/files/extract.ts reads again exactly these). Until the extractor runs, nothing changes: each stays
--    held until it is read clean. Only job rows are added; no finding is touched here.

CREATE TABLE version_releases (
  organisation_id  text NOT NULL,
  version_id       text PRIMARY KEY,
  released_by      text NOT NULL,
  reason           text NOT NULL CHECK (length(btrim(reason)) BETWEEN 1 AND 500),
  held             text NOT NULL CHECK (held IN ('credential','not-scanned')),
  released_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, released_by) REFERENCES users (organisation_id, id)
);

CREATE TABLE untrusted_sources (
  organisation_id  text NOT NULL,
  version_id       text PRIMARY KEY,
  source           text NOT NULL CHECK (source IN ('import','email','transcript','web','document','other')),
  FOREIGN KEY (organisation_id, version_id) REFERENCES versions (organisation_id, id) ON DELETE CASCADE
);

ALTER TABLE transfer_links
  ADD COLUMN untrusted_source text CHECK (untrusted_source IS NULL OR untrusted_source IN ('import','email','transcript','web','document','other')),
  ADD CONSTRAINT transfer_links_untrusted_on_upload CHECK (direction = 'upload' OR untrusted_source IS NULL);

INSERT INTO job_outbox (id, kind, payload, idempotency_key)
SELECT 'job_' || replace(gen_random_uuid()::text, '-', ''),
       'library.file.extract',
       jsonb_build_object('organisationId', v.organisation_id, 'pageId', v.page_id, 'versionId', v.id, 'version', v.number),
       'library.file.extract:' || v.id || ':office'
  FROM versions v
  JOIN pages p ON p.organisation_id = v.organisation_id AND p.id = v.page_id AND p.kind = 'file'
  JOIN blobs b ON b.hash = v.blob_hash
  JOIN file_texts ft ON ft.version_id = v.id AND ft.status = 'not-scanned' AND ft.reason = 'unsupported-type'
 WHERE v.purged_at IS NULL
   AND v.credential_flagged
   AND b.content_type IN ('application/vnd.openxmlformats-officedocument.presentationml.presentation',
                          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
ON CONFLICT (idempotency_key) DO NOTHING;
