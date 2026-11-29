-- Cape Calls — 0032: numbers bought in Admin → Provider (stage 6 B3; plan 05 B.3, founder D22).
--
-- An admin may buy a number inside Cape, after a typed confirmation, on the operator's own Telnyx account
-- (D16). The order is placed assigned to the instance's TeXML app; the engine's background pass polls it until
-- Telnyx says what became of it, and an active number gets its `numbers` row (driver `telnyx`, the client the
-- admin chose). Countries with ordering requirements (ZA) are never ordered here — Cape shows the requirements and
-- links to Mission Control, and never collects a document.
--
-- `state` is Cape's reading of the provider's order (`lib/provider/telnyx/numbers.ts` `orderState`):
-- pending → active | requirements_needed | failed. The costs are the ones Telnyx quoted when the admin confirmed.

CREATE TABLE number_orders (
  id text PRIMARY KEY, -- nor_
  provider_order_id text NOT NULL UNIQUE,
  e164 text NOT NULL CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'active', 'requirements_needed', 'failed')),
  detail text,
  upfront_cost text NOT NULL,
  monthly_cost text NOT NULL,
  currency text NOT NULL,
  number_id text REFERENCES numbers(id) ON DELETE SET NULL,
  ordered_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  checked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX number_orders_open_idx ON number_orders (checked_at) WHERE state IN ('pending', 'requirements_needed');
