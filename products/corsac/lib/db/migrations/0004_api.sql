CREATE TABLE api_idempotency (
  key text PRIMARY KEY,
  request_sha256 text NOT NULL,
  status integer NOT NULL,
  body jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
