-- 0035_library_filing: Corsac files its signed documents in Vulpes Library, when an admin chooses to.
--
-- Library is the suite's one document home (docs/2026-11-03-library-document-home.md): each completed document's
-- sealed PDF is filed there through Library's one door, `/api/suite/documents`, on
-- `@codefox/shared/contracts/library-filing.ts`, signed with this pair's secret (LIBRARY_CORSAC_SECRET) and sent
-- from the job outbox, so Library being down never touches a seal.
--
--   instance_settings.library_filing  the kinds of document an admin chose to file, from the contract's list for
--       Corsac (today one: 'signed'). Empty, the default, files nothing: an apex or a secret never turns it on.
ALTER TABLE instance_settings
  ADD COLUMN library_filing text[] NOT NULL DEFAULT '{}'
  CHECK (library_filing <@ ARRAY['signed']::text[]);
