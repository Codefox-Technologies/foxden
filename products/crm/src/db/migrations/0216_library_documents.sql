-- Client documents in Library (phase 2, docs/2026-10-30-library-design.md
-- §14): with `client_documents_in` at library, an admin moves the documents
-- that may leave Fennec into each company's client space. Each document
-- records where it went, or why Library refused it.
--
-- The document and its versions stay here: Fennec shows a moved one as moved,
-- with its Library page, and the version files stay on the uploads volume, so
-- switching back loses nothing. A refusal (a file whose bytes no longer match
-- their hash, say) stops that document: the move does not try it again until
-- the refusal is cleared.
ALTER TABLE documents
  ADD COLUMN library_page_id text,
  ADD COLUMN library_page_url text,
  ADD COLUMN library_moved_at timestamptz,
  ADD COLUMN library_refusal_code text,
  ADD COLUMN library_refusal text;

-- Moved means the page is known: the three are written together.
ALTER TABLE documents
  ADD CONSTRAINT documents_library_moved_ck CHECK (
    (library_page_id IS NULL AND library_page_url IS NULL AND library_moved_at IS NULL)
    OR (library_page_id IS NOT NULL AND library_page_url IS NOT NULL AND library_moved_at IS NOT NULL)
  );
