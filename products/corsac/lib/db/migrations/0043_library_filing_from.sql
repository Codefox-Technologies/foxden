-- 0043_library_filing_from: which signed documents are filed in Vulpes Library, where filing is on.
--
-- Until now filing (0035, `library_filing`) was all or nothing: every completed document's signed PDF, or none.
-- A new install now starts with filing on for the documents another product made here (a Vulpes room's, or the
-- paper Fennec drew for a deal), and leaves the documents a person made by hand to their owner
-- (product owner, 17 Nov 2026; lib/library/new-install.ts).
--
--   instance_settings.library_filing_from  'all'       every signed document that is not private or practice
--                                          'products'  only a document an agent's key made
--
-- **An install that exists is not changed.** The column's default is 'all', which is what `library_filing` has
-- always meant, so a row that files nothing still files nothing and a row that files signed documents still
-- files every one of them. No row's `library_filing` is touched here. The new install's choice is written as its
-- own row when its first person is made, never as a default a reader falls back to.
ALTER TABLE instance_settings
  ADD COLUMN library_filing_from text NOT NULL DEFAULT 'all'
  CHECK (library_filing_from IN ('all', 'products'));
