-- Plan 9: the api_keys table (0001) goes live. Constrain scope to the §4
-- vocabulary before any row can be minted with something else.
ALTER TABLE api_keys
  ADD CONSTRAINT api_keys_scope_check CHECK (scope IN ('read', 'readwrite'));
