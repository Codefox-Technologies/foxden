-- 0008_api_key_scope: API keys were all-or-nothing. Every csk_ key could do
-- every privileged operation (mint public signing links, hand out signing
-- tokens, rotate webhook secrets, read audit logs) and never expired — so one
-- leaked key was the whole instance, forever. Two columns fix that:
--
--   scope       'read' | 'full'   — a 'read' key is refused on mutating v1
--                                    routes (POST/PATCH/DELETE, send, void,
--                                    direct-link, rotate-secret, signing-url).
--   expires_at  timestamptz NULL  — NULL keeps the historical never-expire
--                                    behaviour; a value makes verifyBearer
--                                    reject the key past that instant.
--
-- Existing keys default to 'full' + no expiry: identical behaviour to before,
-- so the migration is non-breaking. Narrow keys are opt-in at creation.
ALTER TABLE api_keys
  ADD COLUMN scope text NOT NULL DEFAULT 'full',
  ADD COLUMN expires_at timestamptz;

ALTER TABLE api_keys
  ADD CONSTRAINT api_keys_scope_valid CHECK (scope IN ('read', 'full'));
