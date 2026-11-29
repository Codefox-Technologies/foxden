-- Cape Calls — 0034: the lawful-call admission, v1, and its calling rules (plan 03 P3).
--
-- P1 made the admission one pure function with a row per evaluation (0029 `call_admissions`). This adds what its
-- later rules read:
--
--  1. `outbound_settings`: Admin → Calling, one row per tenant (absent = the defaults in `lib/admin/calling.ts`): the
--     countries a call may go to (default ZA), the line a dial uses when the agent picks none, and which kinds of
--     call each team may make. M1 has no team table: a team is a role — agents, and leads (an admin can do what a
--     lead can). Sales is enabled for nobody until an admin says so.
--  2. `admission_overrides`: the founder's D9 (8 Oct 2026) — an operator-allowed override of the consent evidence rule for
--     the owner's own B2B sales calls, a logged admin setting. SA calling hours and do-not-call always apply. Append-only: each switch on or
--     off is a row with who and why, and the latest row is the setting. It is honoured only on an instance whose
--     operator allows it (`CAPE_OWN_B2B_SALES=allowed`, Codefox's own); customer instances keep the stricter
--     default whatever a row says.
--  3. `consent_records`: the evidence a sales call needs on every other instance (`01` §6.2, POPIA s69): consent
--     given (or refused) on a call — the recording and the offset into it — and existing customers an admin
--     records. Append-only; the latest record for a number decides.
--  4. `registry_clearances`: the national opt-out registry's "not blocked" answers, by number and until when. Empty
--     until a registry exists (no API is published): deny-by-default, so an existing customer who has not
--     expressly consented is refused for sales until their number is cleared.

CREATE TABLE outbound_settings (
  tenant_id text PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  -- ISO 3166-1 alpha-2 codes, e.g. ["ZA"].
  countries jsonb NOT NULL DEFAULT '["ZA"]'::jsonb,
  -- Null: the tenant's oldest line on this instance's driver (the P1 default).
  default_number_id text REFERENCES numbers(id) ON DELETE RESTRICT,
  -- { "agent": [purpose…], "lead": [purpose…] }, purposes from 'reply' | 'service' | 'sales'.
  purposes jsonb NOT NULL DEFAULT '{"agent":["reply","service"],"lead":["reply","service"]}'::jsonb,
  updated_by text REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT outbound_settings_countries_array CHECK (jsonb_typeof(countries) = 'array'),
  CONSTRAINT outbound_settings_purposes_object CHECK (jsonb_typeof(purposes) = 'object'
    AND jsonb_typeof(purposes->'agent') = 'array' AND jsonb_typeof(purposes->'lead') = 'array')
);

CREATE TABLE admission_overrides (
  id text PRIMARY KEY, -- aov_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  state text NOT NULL,
  reason text NOT NULL,
  set_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  set_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- Optional: an "on" that lapses by itself.
  expires_at timestamptz,
  CONSTRAINT admission_overrides_kind_check CHECK (kind IN ('own-b2b-sales')),
  CONSTRAINT admission_overrides_state_check CHECK (state IN ('on', 'off')),
  CONSTRAINT admission_overrides_reason_check CHECK (length(btrim(reason)) > 0),
  CONSTRAINT admission_overrides_expiry_on_only CHECK (expires_at IS NULL OR state = 'on')
);
CREATE INDEX admission_overrides_latest_idx ON admission_overrides (tenant_id, kind, set_at DESC, id DESC);

CREATE TABLE consent_records (
  id text PRIMARY KEY, -- cns_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  e164 text NOT NULL,
  kind text NOT NULL,
  outcome text NOT NULL,
  source text NOT NULL,
  -- On a call: the call, its recording and how far into it the agent said so (ms; null when nothing was recording).
  interaction_id text,
  recording_id text REFERENCES recordings(id) ON DELETE RESTRICT,
  offset_ms integer,
  script_version text,
  -- An existing customer's reference (account, invoice, contract), or a note.
  reference text,
  recorded_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT consent_records_e164_check CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT consent_records_kind_check CHECK (kind IN ('consent', 'existing-customer')),
  CONSTRAINT consent_records_outcome_check CHECK (outcome IN ('given', 'refused')),
  CONSTRAINT consent_records_source_check CHECK (source IN ('on-call', 'admin')),
  CONSTRAINT consent_records_on_call_has_call CHECK (source <> 'on-call' OR interaction_id IS NOT NULL),
  CONSTRAINT consent_records_offset_with_recording CHECK ((offset_ms IS NULL) OR (recording_id IS NOT NULL AND offset_ms >= 0)),
  CONSTRAINT consent_records_customer_has_reference CHECK (kind <> 'existing-customer' OR (outcome = 'given' AND length(btrim(COALESCE(reference, ''))) > 0)),
  CONSTRAINT consent_records_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id) REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT consent_records_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT
);
CREATE INDEX consent_records_number_idx ON consent_records (tenant_id, client_id, e164, recorded_at DESC);

CREATE TABLE registry_clearances (
  id text PRIMARY KEY, -- rgc_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  e164 text NOT NULL,
  cleared_until timestamptz NOT NULL,
  source text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT registry_clearances_e164_check CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$')
);
CREATE INDEX registry_clearances_number_idx ON registry_clearances (tenant_id, e164, cleared_until DESC);

-- Evidence is never rewritten: the three ledgers are append-only, as `call_admissions` is (0029).
CREATE FUNCTION admission_ledger_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (% refused)', TG_TABLE_NAME, TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER admission_overrides_append_only_trg BEFORE UPDATE OR DELETE ON admission_overrides
  FOR EACH ROW EXECUTE FUNCTION admission_ledger_append_only();
CREATE TRIGGER consent_records_append_only_trg BEFORE UPDATE OR DELETE ON consent_records
  FOR EACH ROW EXECUTE FUNCTION admission_ledger_append_only();
CREATE TRIGGER registry_clearances_append_only_trg BEFORE UPDATE OR DELETE ON registry_clearances
  FOR EACH ROW EXECUTE FUNCTION admission_ledger_append_only();
