-- 0047_oauth_table_parity: bring 0007's two OAuth tables to the shape every suite product's store reads, so the
-- six-method adapter is one shared one (`packages/shared/src/mcp/oauth-drizzle.ts`) checked by
-- `packages/shared/tests/mcp-oauth-schema-parity.test.ts`.
--
--   oauth_clients.client_secret_hash  text NULL              -- sha256 of a confidential client's secret. NULL is
--                                                              a public client (PKCE only), which every existing
--                                                              row is: Library has no hand-made clients yet.
--   oauth_clients.manual              boolean NOT NULL       -- true for a client created by hand. Nothing sets it
--                                     DEFAULT false            yet; every existing row is DCR or CIMD.
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS client_secret_hash text;
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false;

-- An exchange finds its code by `code_hash`, so two rows with one hash would let one code redeem either grant.
-- 0007 declared it UNIQUE, but the Drizzle mirror did not, so a database built from the mirror (drizzle-kit push)
-- would have none. Make it a fact wherever it is missing, refusing loudly rather than picking a winner if a
-- duplicate exists: those rows need a human, and codes live five minutes, so waiting them out is the fix.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_index i
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey)
     WHERE i.indrelid = 'oauth_auth_codes'::regclass AND i.indisunique AND i.indnatts = 1 AND a.attname = 'code_hash'
  ) THEN
    IF EXISTS (SELECT 1 FROM oauth_auth_codes GROUP BY code_hash HAVING count(*) > 1) THEN
      RAISE EXCEPTION 'oauth_auth_codes has duplicate code_hash rows; resolve them before 0047 can add the unique constraint';
    END IF;
    ALTER TABLE oauth_auth_codes ADD CONSTRAINT oauth_auth_codes_code_hash_key UNIQUE (code_hash);
  END IF;
END $$;
