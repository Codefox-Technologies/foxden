-- Cape Calls — 0048: lists, leads and preview dialling (plan 03 P6, stage 8a).
--
-- An admin uploads a file of people to call (CSV, TSV or .xlsx). The request only streams it to disk and records the
-- list; the engine's worker reads it — first its header and a few rows, so the admin can map the columns, then every
-- row — and checks each one before any of it can be called:
--
--   uploaded ──(header read)──▶ mapping ──(columns mapped)──▶ queued ──▶ processing ──▶ ready | failed
--   anything but processing ──(archived by an admin)──▶ archived
--
--  1. `list_templates`: a column mapping saved under a name, offered again for a file with the same header row.
--  2. `lists` (`lst_`): the file, the mapping, the kind of call every lead on it is (`purpose`), and for sales what the
--     calls rest on (`sales_basis`: the evidence ledger, or D9's Codefox-own setting), how duplicates are judged, the
--     line it is called from, and the counts. Only a `ready` list is dialable.
--  3. `leads` (`led_`): one kept row — who, and the agent holding it for a preview (`previewing`, one at a time per
--     agent, never two agents on one lead) until she calls it or skips it. `customer_record_id` is the existing-customer
--     record this row's reference made (or found) in `consent_records`, when the list was told to record them.
--  4. `lead_numbers` (`lnm_`): its numbers in the order they are tried, each with its kind, the column it came from,
--     the callee's IANA zone, and whether it may be called from this list (`active`, else why not).
--  5. `list_rows_rejected`: every row that could not be kept — the cells exactly as uploaded, and why — so the report
--     can show it and the admin can download the rejected rows, fix them and upload them again.
--
-- `consent_records` gains `source = 'import'` and `list_id`: the one kind of evidence a file can carry is an existing
-- customer's reference. Consent itself is never imported (0035: consent is only ever on its own call's recording).

CREATE TABLE list_templates (
  id text PRIMARY KEY, -- ltp_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name text NOT NULL,
  mapping jsonb NOT NULL,
  -- The header row it was saved from: a new file whose headers match is offered this template first.
  headers jsonb NOT NULL,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT list_templates_name CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT list_templates_mapping_object CHECK (jsonb_typeof(mapping) = 'object'),
  CONSTRAINT list_templates_headers_array CHECK (jsonb_typeof(headers) = 'array')
);
CREATE UNIQUE INDEX list_templates_name_idx ON list_templates (tenant_id, lower(name));

CREATE TABLE lists (
  id text PRIMARY KEY, -- lst_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  -- Set when the list is mapped: the client its calls are made for.
  client_id text,
  name text NOT NULL,
  state text NOT NULL DEFAULT 'uploaded',
  purpose text,
  sales_basis text,
  dedupe text,
  number_id text REFERENCES numbers(id) ON DELETE RESTRICT,
  import_customers boolean NOT NULL DEFAULT false,
  mapping jsonb,
  template_id text REFERENCES list_templates(id) ON DELETE SET NULL,
  -- The file, kept under STORAGE_DIR (`storage_key`), and what it is.
  file_name text NOT NULL,
  file_format text NOT NULL,
  file_bytes bigint NOT NULL,
  file_sha256 text NOT NULL,
  storage_key text NOT NULL,
  -- What the worker read at `mapping`: the header row and up to five data rows.
  headers jsonb,
  sample jsonb,
  rows_total integer,
  rows_done integer NOT NULL DEFAULT 0,
  rows_accepted integer NOT NULL DEFAULT 0,
  rows_rejected integer NOT NULL DEFAULT 0,
  customers_recorded integer NOT NULL DEFAULT 0,
  error text,
  -- The worker holding it (a pass that dies leaves a stale hold another pass takes back).
  worker_id text,
  worker_at timestamptz,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  mapped_by text REFERENCES users(id) ON DELETE RESTRICT,
  mapped_at timestamptz,
  ready_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE RESTRICT,
  archived_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT lists_name CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  CONSTRAINT lists_state CHECK (state IN ('uploaded', 'mapping', 'queued', 'processing', 'ready', 'failed', 'archived')),
  CONSTRAINT lists_purpose CHECK (purpose IS NULL OR purpose IN ('reply', 'service', 'sales')),
  CONSTRAINT lists_sales_basis CHECK (sales_basis IS NULL OR sales_basis IN ('evidence', 'own-b2b')),
  -- A sales list says what its calls rest on; no other kind has one.
  CONSTRAINT lists_sales_has_basis CHECK (purpose IS NULL OR (purpose = 'sales') = (sales_basis IS NOT NULL)),
  CONSTRAINT lists_dedupe CHECK (dedupe IS NULL OR dedupe IN ('list', 'client')),
  CONSTRAINT lists_format CHECK (file_format IN ('csv', 'tsv', 'xlsx')),
  -- Everything from `queued` on was mapped: the kind of call, the client, the mapping.
  CONSTRAINT lists_mapped CHECK (state IN ('uploaded', 'mapping') OR (state = 'failed' AND mapping IS NULL) OR state = 'archived'
    OR (purpose IS NOT NULL AND client_id IS NOT NULL AND dedupe IS NOT NULL AND mapping IS NOT NULL AND mapped_by IS NOT NULL)),
  CONSTRAINT lists_ready_at CHECK (state <> 'ready' OR ready_at IS NOT NULL),
  CONSTRAINT lists_archived CHECK ((state = 'archived') = (archived_at IS NOT NULL AND archived_by IS NOT NULL)),
  CONSTRAINT lists_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id) REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT lists_line_of_client_fk FOREIGN KEY (number_id, tenant_id, client_id) REFERENCES numbers (id, tenant_id, client_id) ON DELETE RESTRICT
);
CREATE INDEX lists_tenant_idx ON lists (tenant_id, created_at DESC);
CREATE INDEX lists_work_idx ON lists (created_at) WHERE state IN ('uploaded', 'queued', 'processing');

CREATE TABLE leads (
  id text PRIMARY KEY, -- led_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  list_id text NOT NULL REFERENCES lists(id) ON DELETE RESTRICT,
  -- The row in the file, counting the header row as 1 (as a spreadsheet numbers it).
  row_number integer NOT NULL,
  name text NOT NULL,
  company text,
  email text,
  reference text,
  -- The list's extra columns: [{ "label": header, "value": cell }].
  fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Kept with a note: a number dropped, a leading 0 put back.
  warnings jsonb NOT NULL DEFAULT '[]'::jsonb,
  customer_record_id text REFERENCES consent_records(id) ON DELETE RESTRICT,
  state text NOT NULL DEFAULT 'new',
  claimed_by text REFERENCES users(id) ON DELETE RESTRICT,
  claimed_at timestamptz,
  skipped_at timestamptz,
  skips integer NOT NULL DEFAULT 0,
  closed_at timestamptz,
  closed_by text REFERENCES users(id) ON DELETE RESTRICT,
  close_reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT leads_name CHECK (length(btrim(name)) > 0),
  CONSTRAINT leads_state CHECK (state IN ('new', 'previewing', 'done')),
  CONSTRAINT leads_held CHECK ((state = 'previewing') = (claimed_by IS NOT NULL AND claimed_at IS NOT NULL)),
  CONSTRAINT leads_closed CHECK ((state = 'done') = (closed_at IS NOT NULL AND close_reason IS NOT NULL)),
  CONSTRAINT leads_close_reason CHECK (close_reason IS NULL OR close_reason IN ('called', 'expired', 'archived')),
  CONSTRAINT leads_fields_array CHECK (jsonb_typeof(fields) = 'array'),
  CONSTRAINT leads_warnings_array CHECK (jsonb_typeof(warnings) = 'array'),
  CONSTRAINT leads_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id) REFERENCES clients (id, tenant_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX leads_list_row_idx ON leads (list_id, row_number);
-- The next lead to preview on a list: never skipped first, then the file's order.
CREATE INDEX leads_next_idx ON leads (list_id, skipped_at NULLS FIRST, row_number) WHERE state = 'new';
-- One lead held per agent at a time (a second tab gets the same one), and the holds read for expiry.
CREATE UNIQUE INDEX leads_one_held_idx ON leads (claimed_by) WHERE state = 'previewing';
CREATE INDEX leads_held_idx ON leads (tenant_id, claimed_at) WHERE state = 'previewing';

CREATE TABLE lead_numbers (
  id text PRIMARY KEY, -- lnm_
  lead_id text NOT NULL REFERENCES leads(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  e164 text NOT NULL,
  -- 'mobile' | 'landline' | 'other' | 'unknown', from the numbering plan.
  kind text NOT NULL,
  -- The order it is tried in (1 = first), the column's label, and the cell as uploaded.
  position smallint NOT NULL,
  label text,
  raw text NOT NULL,
  active boolean NOT NULL,
  inactive_reason text,
  zone text NOT NULL,
  zone_source text NOT NULL,
  CONSTRAINT lead_numbers_e164 CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT lead_numbers_kind CHECK (kind IN ('mobile', 'landline', 'other', 'unknown')),
  CONSTRAINT lead_numbers_position CHECK (position BETWEEN 1 AND 3),
  CONSTRAINT lead_numbers_inactive_reason CHECK ((active) = (inactive_reason IS NULL)),
  CONSTRAINT lead_numbers_reason CHECK (inactive_reason IS NULL OR inactive_reason IN
    ('country_not_allowed', 'not_za', 'own_number', 'duplicate', 'suppressed', 'no_basis')),
  CONSTRAINT lead_numbers_zone_source CHECK (zone_source IN ('number', 'line'))
);
CREATE UNIQUE INDEX lead_numbers_order_idx ON lead_numbers (lead_id, position);
-- Dedupe across a client's lists, and the past attempts on a Preview card.
CREATE INDEX lead_numbers_client_idx ON lead_numbers (client_id, e164);

CREATE TABLE list_rows_rejected (
  list_id text NOT NULL REFERENCES lists(id) ON DELETE RESTRICT,
  row_number integer NOT NULL,
  reason text NOT NULL,
  detail text,
  -- The row's cells exactly as the file had them (strings), for the report and the download.
  cells jsonb NOT NULL,
  PRIMARY KEY (list_id, row_number),
  CONSTRAINT list_rows_rejected_reason CHECK (reason IN
    ('missing_name', 'invalid_number', 'country_not_allowed', 'not_za', 'own_number', 'duplicate', 'suppressed', 'no_basis')),
  CONSTRAINT list_rows_rejected_cells_array CHECK (jsonb_typeof(cells) = 'array')
);
CREATE INDEX list_rows_rejected_reason_idx ON list_rows_rejected (list_id, reason, row_number);

-- The one kind of evidence a file can carry: an existing customer's reference, recorded by the admin who loaded it.
ALTER TABLE consent_records ADD COLUMN list_id text REFERENCES lists(id) ON DELETE RESTRICT;
ALTER TABLE consent_records DROP CONSTRAINT consent_records_source_check;
ALTER TABLE consent_records ADD CONSTRAINT consent_records_source_check CHECK (source IN ('on-call', 'admin', 'import'));
ALTER TABLE consent_records ADD CONSTRAINT consent_records_import_is_customer CHECK
  (source <> 'import' OR (kind = 'existing-customer' AND list_id IS NOT NULL));
