-- 0040_suite_files: the `codefox` gateway's file store.
--
-- An agent connected to the gateway uploads, writes and downloads files through
-- it (codefox_upload_file, codefox_write_file, codefox_download_file, ...), and
-- a file a product returns as an embedded resource is kept here too
-- (`captured`), so it can be handed to another product by handle
-- (`codefox-file:fil_...`) without its bytes going through the model.
--
-- Schema of record: `src/db/schema/suite-files.ts`. The short version:
--
--  - One row per file, the bytes in the row (bytea), at most 50 MB each; 1 GB
--    per organisation and a seven-day expiry are enforced by the service
--    (`modules/suite-files/service.ts`, constants in `suite-mcp/files.ts`).
--  - Only the owner reads, lists or deletes a file. An agent identity owns its
--    own files. The suite events router's hourly purge deletes expired rows.
--  - `pending` is a file whose upload URL was handed out and whose bytes have
--    not arrived; it expires with the URL (15 minutes).
--  - `suite_file_tokens` records each redeemed upload or download token by its
--    jti, which is what makes the signed tokens single-use.
--
-- Additive only: two new tables, nothing existing touched. Never edit an
-- applied migration; add a new file instead.

CREATE TABLE suite_files (
  id                text PRIMARY KEY,
  org_id            text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  owner_identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  file_name         text NOT NULL,
  mime_type         text NOT NULL,
  size_bytes        bigint NOT NULL DEFAULT 0,
  sha256            text,
  bytes             bytea,
  status            text NOT NULL DEFAULT 'ready',
  source            text NOT NULL,
  source_product    text,
  source_tool       text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,

  CONSTRAINT suite_files_id_ck CHECK (id ~ '^fil_[a-z0-9]+$'),
  CONSTRAINT suite_files_status_ck CHECK (status IN ('pending', 'ready')),
  CONSTRAINT suite_files_source_ck CHECK (source IN ('upload', 'url', 'written', 'captured')),
  CONSTRAINT suite_files_name_ck CHECK (char_length(file_name) BETWEEN 1 AND 255),
  CONSTRAINT suite_files_mime_ck CHECK (char_length(mime_type) BETWEEN 1 AND 255),
  -- 50 MB: MAX_FILE_BYTES in `src/suite-mcp/files.ts`.
  CONSTRAINT suite_files_size_ck CHECK (size_bytes BETWEEN 0 AND 52428800),
  CONSTRAINT suite_files_sha256_ck CHECK (sha256 IS NULL OR sha256 ~ '^[0-9a-f]{64}$'),
  -- A ready file always has its bytes, their digest and their true size.
  CONSTRAINT suite_files_ready_ck CHECK (
    status <> 'ready' OR (bytes IS NOT NULL AND sha256 IS NOT NULL AND octet_length(bytes) = size_bytes)
  ),
  CONSTRAINT suite_files_pending_ck CHECK (status <> 'pending' OR bytes IS NULL),
  -- A captured file says which product and tool returned it.
  CONSTRAINT suite_files_captured_ck CHECK (
    source <> 'captured' OR (source_product IS NOT NULL AND source_tool IS NOT NULL)
  ),
  CONSTRAINT suite_files_expiry_ck CHECK (expires_at > created_at)
);

-- `codefox_list_files` and `resources/list`: one owner's files, newest first.
CREATE INDEX suite_files_owner_idx ON suite_files (owner_identity_id, created_at, id);
-- The organisation's quota, summed on every create.
CREATE INDEX suite_files_org_idx ON suite_files (org_id);
-- The purge.
CREATE INDEX suite_files_expires_idx ON suite_files (expires_at);

CREATE TABLE suite_file_tokens (
  jti         text PRIMARY KEY,
  file_id     text NOT NULL REFERENCES suite_files(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  redeemed_at timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,

  CONSTRAINT suite_file_tokens_kind_ck CHECK (kind IN ('upload', 'download')),
  CONSTRAINT suite_file_tokens_jti_ck CHECK (jti ~ '^[A-Za-z0-9_-]{16,64}$')
);

CREATE INDEX suite_file_tokens_expires_idx ON suite_file_tokens (expires_at);
