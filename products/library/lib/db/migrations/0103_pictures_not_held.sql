-- Library, 0103: a picture or a film is not held for not being scanned (owner, 19 Nov 2026; lib/files/types.ts
-- `heldWhenNotScanned`, decided once by the extractor, lib/files/extract.ts).
--
-- Vulpes reads no text from an image or a video, so the extractor marked every one `not-scanned` and kept it
-- flagged, held from rooms, share links, agents and exports until a manager released it, though it has no text
-- to hold a credential. From this release the extractor no longer flags them. This puts the versions it held
-- before on the same footing:
--
-- 1. Each live file version whose bytes are a raster image (any `image/` type but SVG) or a video, that is held
--    only because it was not scanned (`file_texts` says `not-scanned`, so no scan ever ran, nothing was found and
--    no release was needed), is no longer flagged. A version held because a credential was found was scanned
--    (`scanned`) and is never touched; neither is an SVG, an archive, a scanned PDF or any other type, nor a
--    PDF the renderer made of a flagged page. No release row is written: nobody released them, the rule changed.
-- 2. An SVG with an XML prolog, which the sniffer calls `application/xml`, is text the extractor now reads: each
--    live one still held as `unsupported-type` is queued for one more read (lib/files/extract.ts reads again
--    exactly these), as 0050 queued decks and workbooks. Until it runs each stays held; only job rows are added.

UPDATE versions v
   SET credential_flagged = false
  FROM pages p, blobs b, file_texts ft
 WHERE p.organisation_id = v.organisation_id AND p.id = v.page_id AND p.kind = 'file'
   AND b.hash = v.blob_hash
   AND ft.version_id = v.id AND ft.status = 'not-scanned'
   AND v.credential_flagged
   AND v.purged_at IS NULL
   AND ((b.content_type LIKE 'image/%' AND b.content_type <> 'image/svg+xml') OR b.content_type LIKE 'video/%');

INSERT INTO job_outbox (id, kind, payload, idempotency_key)
SELECT 'job_' || replace(gen_random_uuid()::text, '-', ''),
       'library.file.extract',
       jsonb_build_object('organisationId', v.organisation_id, 'pageId', v.page_id, 'versionId', v.id, 'version', v.number),
       'library.file.extract:' || v.id || ':xml'
  FROM versions v
  JOIN pages p ON p.organisation_id = v.organisation_id AND p.id = v.page_id AND p.kind = 'file'
  JOIN blobs b ON b.hash = v.blob_hash
  JOIN file_texts ft ON ft.version_id = v.id AND ft.status = 'not-scanned' AND ft.reason = 'unsupported-type'
 WHERE v.purged_at IS NULL
   AND v.credential_flagged
   AND b.content_type IN ('application/xml', 'image/svg+xml')
ON CONFLICT (idempotency_key) DO NOTHING;
