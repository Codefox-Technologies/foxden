-- Library, 0029: an upload link keeps what its call said (§12; products/library/docs/mcp-server.md).
-- A file or an artifact's zip too large for an MCP call travels by a single-use upload link
-- (`transfer_links`, 0005). Until now the version its bytes became had none of what `save_page` was
-- told: no session, no note, no provenance and no cut. The link now carries them, and the version is
-- made with them when the bytes arrive (lib/files/transfer.ts). Self-contained: it references pages.
--
-- 1. `mcp_session_id` and `note`: the call's session (so the session reverts as one) and its note.
-- 2. `source_commit`: the git commit the bytes were built from, held to the shape `versions` holds it
--    to (0010).
-- 3. `cut`, `audience`, `other_cut_page_id`: which cut of an item the version is, who it is for and the
--    page holding the other cut, as `version_cuts` (0019) holds them, written in the upload's own
--    transaction. The other cut's page may go first (the trash's final removal): then it is forgotten,
--    as `version_cuts` forgets it.
--
-- Only an upload link says any of these; a download link says none.

ALTER TABLE transfer_links
  ADD COLUMN mcp_session_id text,
  ADD COLUMN note text,
  ADD COLUMN source_commit text CHECK (source_commit IS NULL OR source_commit ~ '^([0-9a-f]{40}|[0-9a-f]{64})$'),
  ADD COLUMN cut text CHECK (cut IN ('open','locked')),
  ADD COLUMN audience text CHECK (length(audience) BETWEEN 1 AND 200),
  ADD COLUMN other_cut_page_id text,
  ADD CONSTRAINT transfer_links_other_cut_fk FOREIGN KEY (organisation_id, other_cut_page_id)
    REFERENCES pages (organisation_id, id) ON DELETE SET NULL (other_cut_page_id),
  ADD CONSTRAINT transfer_links_said_on_upload CHECK (
    direction = 'upload' OR (mcp_session_id IS NULL AND note IS NULL AND source_commit IS NULL
                             AND cut IS NULL AND audience IS NULL AND other_cut_page_id IS NULL));
