-- Cape Calls — 0031: the phone provider account, held in the database (stage 6 B1; plan 05 Part B).
--
-- Until now an instance's Telnyx credentials lived only in the environment (five `TELNYX_*`). Admin → Provider
-- lets an admin paste their own account's (founder D16: operators bring their own Telnyx account). One source,
-- never merged (`lib/config/provider.ts`): any `TELNYX_*` in the environment and the environment wins whole, the
-- screen is read-only and this table is not read; otherwise this row.
--
--  - One row (`id = 'provider'`): an instance has one phone account.
--  - `api_key_box` is the API key sealed with AES-256-GCM under a key derived from APP_SECRET (salt
--    `cape/provider-credentials/v1`, `@codefox/shared/crypto/secretbox`). The key never leaves the server;
--    `api_key_hint` (its last four characters) is all a screen shows. A box that no longer opens (APP_SECRET
--    changed) refuses the engine's boot (`provider_credentials_unreadable`) and the screen asks for the key again.
--  - The public key verifies webhooks and is public; the account id is the `AccountSid` the engine binds under.
--  - `texml_app_id` / `connection_id` / `outbound_profile_id`: the account's resources Cape uses, chosen on the
--    screen (null until chosen: the engine does not start on a half-chosen account).
--  - `config_generation` goes up on every change. Next re-reads the row when it moves (a new public key verifies
--    at once); the engine binds at boot only and records what it bound in `bound_generation`, so
--    `/api/healthz` can say `providerConfigPending` ("Saved — used after the engine's next restart").

CREATE TABLE provider_accounts (
  id text PRIMARY KEY DEFAULT 'provider' CHECK (id = 'provider'),
  driver text NOT NULL CHECK (driver IN ('telnyx')),
  api_key_box text NOT NULL CHECK (api_key_box LIKE 'v1:%'),
  api_key_hint text NOT NULL CHECK (char_length(api_key_hint) BETWEEN 1 AND 4),
  public_key text NOT NULL,
  account_sid text NOT NULL,
  texml_app_id text,
  connection_id text,
  outbound_profile_id text,
  config_generation integer NOT NULL DEFAULT 1 CHECK (config_generation >= 1),
  bound_generation integer,
  bound_at timestamptz,
  verified_at timestamptz NOT NULL,
  updated_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
