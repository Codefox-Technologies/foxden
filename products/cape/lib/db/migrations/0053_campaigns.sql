-- Cape Calls — 0053: campaigns, configurable two-level outcomes and retry rules (plan 03 P7, stage 8b-1).
--
-- Preview dialling stays the only dial mode. What this adds is how a campaign's lists are called, and when a person is
-- called again:
--
--  1. `outcome_sets` (`ocs_`) and `outcome_set_versions`: an outcome set is two levels deep — groups, each holding the
--     outcomes an agent picks at wrap-up, every outcome with the `01` §1.3 flags (`lib/campaigns/types.ts` is the shape;
--     the definition is jsonb, checked by `lib/campaigns/validate.ts`). An edit makes a new version; versions are
--     append-only, so a call pinned to one (`outbound_attempts.outcome_set_version`) never changes meaning.
--     The two sets Cape shipped fixed in code — plan 03 P2's outbound set and the provisional inbound one — are seeded here
--     as the two BUILT-IN sets, value for value (`lib/campaigns/builtin.ts`; the integration suite checks the two agree),
--     under the names the log has always used (`outbound-p2`, `provisional-m1`). They belong to no tenant and are never
--     changed. Their flags carry what code decided before: "Do not call" opts out (Bastian's mapping, now data).
--  2. `campaigns` (`cmp_`): one client, one kind of call; its caller ID (the chain is lead → list → campaign → line), its
--     window profile (`za-cpa` adds the SA marketing hours; a sales campaign always has it), its ring time (15–40 s), its
--     outcome set, its retry rules (jsonb) and its caps (lifetime per lead; per local day and per 24 hours per person).
--     A list joins at most one campaign (`lists.campaign_id`), only one of its own client and kind of call.
--  3. `leads` gain where the retry engine left them (`lib/campaigns/retry.ts`): `next_eligible_at` and the next number;
--     the verdict of the last attempt (`retry`, `close` or `held` — an unknown placement is never retried by itself,
--     CB-24 — and the attempt it came from); their own caller ID; and two states: `resting` (until `next_eligible_at`)
--     and `blocked` (held for a person). A number not in service is retired (`lead_numbers.inactive_reason =
--     'invalid_number'`).
--  4. `outbound_attempts` gain the campaign, the ring time and the outcome set's version the call was dialled under, and
--     the agent's disposition (the latest wrap-up's outcome). Every attempt already made is pinned to the built-in
--     outbound set's version 1 and keeps its ring time of 25 s; its disposition is taken from its latest
--     `wrapup.recorded`. The log itself is never rewritten.
--  5. 7c's analyses and blind labels name the set they were asked in: a campaign's own set by id and version
--     (`ocs_…@v3`), beside the built-ins' names they already allowed.
--
-- The admission (`lib/outbound/admission.ts`) reads a campaign's state, caps and lead at the dial, at the agent's join
-- and at the executor's fence, so they hold at the moment of dialling.

CREATE TABLE outcome_sets (
  id text PRIMARY KEY, -- ocs_
  -- NULL for a built-in set (every tenant's); otherwise the tenant whose admin made it.
  tenant_id text REFERENCES tenants(id) ON DELETE RESTRICT,
  builtin_key text UNIQUE,
  name text NOT NULL,
  direction text NOT NULL,
  -- The current version; its definition is copied here for reads, and kept for good in `outcome_set_versions`.
  version integer NOT NULL DEFAULT 1,
  definition jsonb NOT NULL,
  created_by text REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by text REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  archived_by text REFERENCES users(id) ON DELETE RESTRICT,
  archived_at timestamptz,
  CONSTRAINT outcome_sets_builtin_or_tenant CHECK ((builtin_key IS NULL) = (tenant_id IS NOT NULL)),
  CONSTRAINT outcome_sets_builtin_key CHECK (builtin_key IS NULL OR builtin_key IN ('outbound-p2', 'provisional-m1')),
  CONSTRAINT outcome_sets_made_by CHECK (builtin_key IS NOT NULL OR created_by IS NOT NULL),
  CONSTRAINT outcome_sets_name CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT outcome_sets_direction CHECK (direction IN ('inbound', 'outbound')),
  CONSTRAINT outcome_sets_version CHECK (version >= 1),
  CONSTRAINT outcome_sets_groups CHECK (jsonb_typeof(definition -> 'groups') = 'array'),
  CONSTRAINT outcome_sets_archived CHECK ((archived_at IS NULL) = (archived_by IS NULL))
);
CREATE UNIQUE INDEX outcome_sets_name_idx ON outcome_sets (tenant_id, lower(name)) WHERE tenant_id IS NOT NULL AND archived_at IS NULL;

CREATE TABLE outcome_set_versions (
  set_id text NOT NULL REFERENCES outcome_sets(id) ON DELETE RESTRICT,
  version integer NOT NULL,
  name text NOT NULL,
  definition jsonb NOT NULL,
  created_by text REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (set_id, version),
  CONSTRAINT outcome_set_versions_groups CHECK (jsonb_typeof(definition -> 'groups') = 'array')
);

-- A version, once written, is what every call pinned to it was wrapped up under: never rewritten, never deleted.
CREATE FUNCTION outcome_set_versions_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'outcome_set_versions is append-only (% refused)', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER outcome_set_versions_append_only_trg BEFORE UPDATE OR DELETE ON outcome_set_versions
  FOR EACH ROW EXECUTE FUNCTION outcome_set_versions_append_only();
CREATE TRIGGER outcome_set_versions_no_truncate_trg BEFORE TRUNCATE ON outcome_set_versions
  FOR EACH STATEMENT EXECUTE FUNCTION admission_ledger_no_truncate();

-- The built-ins are never changed (an admin copies one), and no set is ever deleted (archived instead).
CREATE FUNCTION outcome_sets_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an outcome set is never deleted (archive it)';
  END IF;
  IF OLD.builtin_key IS NOT NULL THEN
    RAISE EXCEPTION 'a built-in outcome set is never changed (%)', OLD.builtin_key;
  END IF;
  IF NEW.builtin_key IS DISTINCT FROM OLD.builtin_key OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id OR NEW.direction IS DISTINCT FROM OLD.direction THEN
    RAISE EXCEPTION 'an outcome set keeps its tenant and direction';
  END IF;
  IF NEW.version < OLD.version THEN
    RAISE EXCEPTION 'an outcome set''s version never goes back';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER outcome_sets_guard_trg BEFORE UPDATE OR DELETE ON outcome_sets FOR EACH ROW EXECUTE FUNCTION outcome_sets_guard();

-- builtins:begin (the integration tests' reset runs this statement again after its TRUNCATE)
INSERT INTO outcome_sets (id, tenant_id, builtin_key, name, direction, version, definition) VALUES
  ('ocs_builtinOutbound1', NULL, 'outbound-p2', 'Outbound (built-in)', 'outbound', 1, $builtin${"groups":[{"code":"connected","label":"Connected","outcomes":[{"code":"interested","label":"Interested","description":"the person called wants to go further (a meeting, a quote, more information)","category":"connected","hotkey":"1","flags":{"humanAnswered":true,"contact":true,"success":false,"optOut":false,"terminal":false,"callback":false,"machine":false}},{"code":"not_interested","label":"Not interested","description":"the customer declined what was offered","category":"connected","hotkey":"2","flags":{"humanAnswered":true,"contact":true,"success":false,"optOut":false,"terminal":true,"callback":false,"machine":false}},{"code":"call_back_later","label":"Call back later","description":"the person asked to be called again at another time","category":"connected","hotkey":"3","flags":{"humanAnswered":true,"contact":true,"success":false,"optOut":false,"terminal":false,"callback":true,"machine":false}},{"code":"wrong_number","label":"Wrong number","description":"the customer reached the wrong place or person","category":"connected","hotkey":"4","flags":{"humanAnswered":true,"contact":false,"success":false,"optOut":false,"terminal":true,"callback":false,"machine":false}},{"code":"do_not_call","label":"Do not call","description":"the person asked not to be called again","category":"connected","hotkey":"5","flags":{"humanAnswered":true,"contact":true,"success":false,"optOut":true,"terminal":true,"callback":false,"machine":false}}]},{"code":"no-contact","label":"No contact","outcomes":[{"code":"left_voicemail","label":"Left voicemail","description":"a voicemail or answering machine answered and the agent left a message","category":"no-contact","hotkey":"6","flags":{"humanAnswered":false,"contact":false,"success":false,"optOut":false,"terminal":false,"callback":false,"machine":true}},{"code":"machine_no_message","label":"Machine, no message","description":"a voicemail or answering machine answered and no message was left","category":"no-contact","hotkey":"7","flags":{"humanAnswered":false,"contact":false,"success":false,"optOut":false,"terminal":false,"callback":false,"machine":true}}]}]}$builtin$::jsonb),
  ('ocs_builtinInbound01', NULL, 'provisional-m1', 'Inbound (built-in, provisional)', 'inbound', 1, $builtin${"groups":[{"code":"inbound","label":"Outcome","outcomes":[{"code":"resolved","label":"Resolved","description":"the customer's need was met on this call","category":"inbound","hotkey":"1","flags":{"humanAnswered":true,"contact":true,"success":true,"optOut":false,"terminal":false,"callback":false,"machine":false}},{"code":"follow_up","label":"Follow up","description":"someone has to act after the call (a promised call back, a check, a fix)","category":"inbound","hotkey":"2","flags":{"humanAnswered":true,"contact":true,"success":false,"optOut":false,"terminal":false,"callback":true,"machine":false}},{"code":"wrong_number","label":"Wrong number","description":"the customer reached the wrong place or person","category":"inbound","hotkey":"3","flags":{"humanAnswered":true,"contact":false,"success":false,"optOut":false,"terminal":false,"callback":false,"machine":false}},{"code":"not_interested","label":"Not interested","description":"the customer declined what was offered","category":"inbound","hotkey":"4","flags":{"humanAnswered":true,"contact":true,"success":false,"optOut":false,"terminal":false,"callback":false,"machine":false}},{"code":"other","label":"Other","description":"the call does not fit the other outcomes","category":"inbound","hotkey":"5","flags":{"humanAnswered":true,"contact":true,"success":false,"optOut":false,"terminal":false,"callback":false,"machine":false}}]}]}$builtin$::jsonb);
INSERT INTO outcome_set_versions (set_id, version, name, definition) SELECT id, version, name, definition FROM outcome_sets WHERE builtin_key IS NOT NULL;
-- builtins:end

CREATE TABLE campaigns (
  id text PRIMARY KEY, -- cmp_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL,
  name text NOT NULL,
  state text NOT NULL DEFAULT 'draft',
  purpose text NOT NULL,
  -- The campaign's caller ID; NULL = the line default (Admin → Calling's default line). A list's or a lead's own wins.
  number_id text,
  window_profile text NOT NULL DEFAULT 'line-hours',
  ring_seconds smallint NOT NULL DEFAULT 25,
  outcome_set_id text NOT NULL REFERENCES outcome_sets(id) ON DELETE RESTRICT,
  retry_rules jsonb NOT NULL DEFAULT '[]'::jsonb,
  cap_lifetime smallint NOT NULL DEFAULT 6,
  cap_daily smallint NOT NULL DEFAULT 2,
  cap_rolling_24h smallint NOT NULL DEFAULT 2,
  -- Bumped by every change: an editor names the version it read.
  version integer NOT NULL DEFAULT 1,
  created_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  activated_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE RESTRICT,
  archived_at timestamptz,
  CONSTRAINT campaigns_name CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  CONSTRAINT campaigns_state CHECK (state IN ('draft', 'active', 'paused', 'archived')),
  CONSTRAINT campaigns_purpose CHECK (purpose IN ('reply', 'service', 'sales')),
  CONSTRAINT campaigns_window_profile CHECK (window_profile IN ('line-hours', 'za-cpa')),
  -- A sales campaign always keeps the SA marketing hours.
  CONSTRAINT campaigns_sales_window CHECK (purpose <> 'sales' OR window_profile = 'za-cpa'),
  -- `01` §2.5: never under 15 s, never over about 40 s.
  CONSTRAINT campaigns_ring CHECK (ring_seconds BETWEEN 15 AND 40),
  CONSTRAINT campaigns_caps CHECK (cap_lifetime BETWEEN 1 AND 20 AND cap_daily BETWEEN 1 AND 10 AND cap_rolling_24h BETWEEN 1 AND 10),
  CONSTRAINT campaigns_rules_array CHECK (jsonb_typeof(retry_rules) = 'array'),
  CONSTRAINT campaigns_version CHECK (version >= 1),
  CONSTRAINT campaigns_activated CHECK (state NOT IN ('active', 'paused') OR activated_at IS NOT NULL),
  CONSTRAINT campaigns_archived CHECK ((state = 'archived') = (archived_at IS NOT NULL AND archived_by IS NOT NULL)),
  CONSTRAINT campaigns_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id) REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT campaigns_line_of_client_fk FOREIGN KEY (number_id, tenant_id, client_id) REFERENCES numbers (id, tenant_id, client_id) ON DELETE RESTRICT
);
CREATE INDEX campaigns_tenant_idx ON campaigns (tenant_id, created_at DESC);

-- A campaign's set is an outbound one, built-in or its own tenant's; an archived campaign stays archived; its client and
-- kind of call never change while it holds a list.
CREATE FUNCTION campaigns_guard() RETURNS trigger AS $$
DECLARE s outcome_sets%ROWTYPE;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = 'archived' AND NEW.state <> 'archived' THEN
    RAISE EXCEPTION 'an archived campaign stays archived';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.purpose IS DISTINCT FROM OLD.purpose OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id)
      AND EXISTS (SELECT 1 FROM lists WHERE campaign_id = NEW.id) THEN
    RAISE EXCEPTION 'a campaign keeps its client and kind of call while it holds a list';
  END IF;
  SELECT * INTO s FROM outcome_sets WHERE id = NEW.outcome_set_id;
  IF s.direction IS DISTINCT FROM 'outbound' OR (s.tenant_id IS NOT NULL AND s.tenant_id <> NEW.tenant_id) THEN
    RAISE EXCEPTION 'a campaign''s outcome set is an outbound set of its own tenant, or a built-in';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER campaigns_guard_trg BEFORE INSERT OR UPDATE ON campaigns FOR EACH ROW EXECUTE FUNCTION campaigns_guard();

ALTER TABLE lists ADD COLUMN campaign_id text REFERENCES campaigns(id) ON DELETE RESTRICT;
CREATE INDEX lists_campaign_idx ON lists (campaign_id) WHERE campaign_id IS NOT NULL;
CREATE FUNCTION lists_campaign_guard() RETURNS trigger AS $$
DECLARE c campaigns%ROWTYPE;
BEGIN
  IF NEW.campaign_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO c FROM campaigns WHERE id = NEW.campaign_id;
  IF c.tenant_id IS DISTINCT FROM NEW.tenant_id OR c.client_id IS DISTINCT FROM NEW.client_id OR c.purpose IS DISTINCT FROM NEW.purpose THEN
    RAISE EXCEPTION 'a list joins only a campaign of its own client and kind of call';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER lists_campaign_guard_trg BEFORE INSERT OR UPDATE OF campaign_id, client_id, purpose, tenant_id ON lists
  FOR EACH ROW EXECUTE FUNCTION lists_campaign_guard();

-- The retry engine's verdicts and the lead's own caller ID.
ALTER TABLE lead_numbers ADD CONSTRAINT lead_numbers_id_lead_key UNIQUE (id, lead_id);
ALTER TABLE lead_numbers DROP CONSTRAINT lead_numbers_reason;
ALTER TABLE lead_numbers ADD CONSTRAINT lead_numbers_reason CHECK (inactive_reason IS NULL OR inactive_reason IN
  ('country_not_allowed', 'not_za', 'own_number', 'duplicate', 'suppressed', 'no_basis', 'invalid_number'));
ALTER TABLE leads
  ADD COLUMN next_eligible_at timestamptz,
  ADD COLUMN next_number_id text,
  ADD COLUMN caller_number_id text,
  ADD COLUMN verdict text,
  ADD COLUMN verdict_reason text,
  ADD COLUMN verdict_attempt_id text REFERENCES outbound_attempts(id) ON DELETE RESTRICT,
  ADD COLUMN verdict_at timestamptz;
ALTER TABLE leads DROP CONSTRAINT leads_state;
ALTER TABLE leads ADD CONSTRAINT leads_state CHECK (state IN ('new', 'previewing', 'resting', 'blocked', 'done'));
ALTER TABLE leads DROP CONSTRAINT leads_close_reason;
ALTER TABLE leads ADD CONSTRAINT leads_close_reason CHECK (close_reason IS NULL OR close_reason IN
  ('called', 'expired', 'archived', 'terminal', 'opted-out', 'callback', 'exhausted', 'no-rule', 'no-numbers'));
ALTER TABLE leads ADD CONSTRAINT leads_next_number_of_lead_fk FOREIGN KEY (next_number_id, id) REFERENCES lead_numbers (id, lead_id) ON DELETE RESTRICT;
ALTER TABLE leads ADD CONSTRAINT leads_caller_of_client_fk FOREIGN KEY (caller_number_id, tenant_id, client_id) REFERENCES numbers (id, tenant_id, client_id) ON DELETE RESTRICT;
-- (Each test below is written so that a NULL can never make it pass: a CHECK that evaluates to NULL is accepted.)
ALTER TABLE leads ADD CONSTRAINT leads_verdict CHECK (
  (verdict IS NULL AND verdict_reason IS NULL AND verdict_attempt_id IS NULL)
  OR (verdict = 'retry' AND next_eligible_at IS NOT NULL AND (verdict_reason IS NULL OR verdict_reason = 'released'))
  OR (verdict = 'close' AND verdict_reason IS NOT NULL AND verdict_reason IN ('terminal', 'opted-out', 'callback', 'exhausted', 'no-rule', 'no-numbers'))
  OR (verdict = 'held' AND verdict_reason IS NOT NULL AND verdict_reason IN ('unresolved', 'awaiting-disposition')));
ALTER TABLE leads ADD CONSTRAINT leads_resting CHECK (state <> 'resting' OR next_eligible_at IS NOT NULL);
ALTER TABLE leads ADD CONSTRAINT leads_blocked CHECK (state <> 'blocked' OR (verdict IS NOT NULL AND verdict = 'held'));
CREATE INDEX leads_resting_idx ON leads (list_id, next_eligible_at) WHERE state = 'resting';

-- What a call was dialled under. Every attempt already made took the built-in outbound set's version 1 and 25 s of ring.
ALTER TABLE outbound_attempts
  ADD COLUMN campaign_id text REFERENCES campaigns(id) ON DELETE RESTRICT,
  ADD COLUMN ring_seconds smallint NOT NULL DEFAULT 25,
  ADD COLUMN outcome_set_id text NOT NULL DEFAULT 'ocs_builtinOutbound1',
  ADD COLUMN outcome_set_version integer NOT NULL DEFAULT 1,
  ADD COLUMN disposition text;
ALTER TABLE outbound_attempts ADD CONSTRAINT outbound_attempts_ring CHECK (ring_seconds BETWEEN 15 AND 40);
ALTER TABLE outbound_attempts ADD CONSTRAINT outbound_attempts_campaign_is_list CHECK (campaign_id IS NULL OR source = 'list');
ALTER TABLE outbound_attempts ADD CONSTRAINT outbound_attempts_disposition CHECK (disposition IS NULL OR disposition ~ '^[a-z][a-z0-9_]{1,39}$');
ALTER TABLE outbound_attempts ADD CONSTRAINT outbound_attempts_outcome_set_fk FOREIGN KEY (outcome_set_id, outcome_set_version)
  REFERENCES outcome_set_versions (set_id, version) ON DELETE RESTRICT;
-- The lead's attempts, and every call to a number (the caps count both).
CREATE INDEX outbound_attempts_lead_idx ON outbound_attempts (source_ref, created_at) WHERE source = 'list';
CREATE INDEX outbound_attempts_number_idx ON outbound_attempts (client_id, to_e164, created_at);

-- No history lost: an attempt's disposition is its call's latest wrap-up (a correction is appended, and the latest wins).
UPDATE outbound_attempts a SET disposition = w.outcome
  FROM (SELECT DISTINCT ON (e.interaction_id) e.interaction_id, e.payload ->> 'outcome' AS outcome
        FROM call_events e WHERE e.type = 'wrapup.recorded' ORDER BY e.interaction_id, e.log_position DESC) w
  WHERE w.interaction_id = a.interaction_id AND w.outcome ~ '^[a-z][a-z0-9_]{1,39}$';

-- 7c (0052) allowed only the built-ins' names: a summary or a blind label of a campaign call names its own set's version.
ALTER TABLE call_analyses DROP CONSTRAINT call_analyses_outcome_set;
ALTER TABLE call_analyses ADD CONSTRAINT call_analyses_outcome_set CHECK (outcome_set IN ('provisional-m1', 'outbound-p2')
  OR outcome_set ~ '^ocs_[0-9A-Za-z]{16}@v[1-9][0-9]*$');
ALTER TABLE outcome_labels DROP CONSTRAINT outcome_labels_set;
ALTER TABLE outcome_labels ADD CONSTRAINT outcome_labels_set CHECK (outcome_set_version IN ('provisional-m1', 'outbound-p2')
  OR outcome_set_version ~ '^ocs_[0-9A-Za-z]{16}@v[1-9][0-9]*$');
