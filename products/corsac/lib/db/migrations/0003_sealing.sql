ALTER TABLE documents ADD COLUMN verification_token text UNIQUE;
ALTER TABLE documents ADD COLUMN finish_text_version integer NOT NULL DEFAULT 1;
ALTER TABLE documents ADD COLUMN certificate_file_key text;

-- §6 TSA policy: default DigiCert, fallback Sectigo
ALTER TABLE instance_settings ALTER COLUMN tsa_urls
  SET DEFAULT '["http://timestamp.digicert.com","http://timestamp.sectigo.com"]'::jsonb;
UPDATE instance_settings
  SET tsa_urls = '["http://timestamp.digicert.com","http://timestamp.sectigo.com"]'::jsonb
  WHERE tsa_urls = '["http://timestamp.digicert.com"]'::jsonb;

CREATE TABLE chain_anchors (
  id text PRIMARY KEY,
  document_id text NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  seq integer NOT NULL,
  head_hash text NOT NULL,
  tsa_url text NOT NULL,
  tst bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chain_anchors_doc_seq_uq UNIQUE (document_id, seq)
);
