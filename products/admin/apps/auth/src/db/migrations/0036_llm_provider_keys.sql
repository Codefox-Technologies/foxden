-- 0036_llm_provider_keys: model vendor keys an owner pastes on the AI gateway
-- page, encrypted at rest, beside the per-vendor env keys that already work.
--
-- An operator hands Admin a key the way a product takes one: paste it, and
-- the suite's shared detection (`detectAiProvider`, packages/shared/src/ai/
-- providers.ts) places it by its shape, or the owner names the vendor. One key
-- per vendor; a pasted key is read before that vendor's env key
-- (`providerCredentials` in src/config/env.ts), so pasting one never needs a
-- restart and removing it falls back to the env key, if there is one.
--
-- The key is AES-256-GCM under the `llm_key` purpose (src/common/crypto.ts),
-- with the derivation's version beside it, as `directory_connections` stores
-- its refresh token. Nothing here holds the key in the clear, and nothing
-- reads it back to a page: the console shows the vendor, how it was placed,
-- who added it and when. The audit log records the same, never the value.
--
-- `provider` is Admin's vendor id (src/modules/llm/providers.ts), checked
-- there rather than by an enum so a new vendor is not a migration. `via` is
-- how it was placed: from the key's prefix, or chosen by the owner.
--
-- Additive only: one new table. Never edit an applied migration.

CREATE TABLE IF NOT EXISTS llm_provider_keys (
  provider      text PRIMARY KEY,
  key_encrypted text NOT NULL,
  key_version   integer NOT NULL,
  via           text NOT NULL,
  added_by      text REFERENCES identities(id) ON DELETE SET NULL,
  added_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT llm_provider_keys_provider_ck CHECK (length(btrim(provider)) > 0),
  CONSTRAINT llm_provider_keys_via_ck CHECK (via IN ('key_prefix', 'chosen'))
);
