-- 0008_acquisition_v2_foundations: add fenced jobs and revisioned acquisition V2 storage.

ALTER TABLE job_outbox
  ADD COLUMN lease_generation integer NOT NULL DEFAULT 0,
  ADD COLUMN lease_expires_at timestamptz;

UPDATE job_outbox
SET lease_expires_at = locked_at + interval '10 minutes'
WHERE status = 'running' AND locked_at IS NOT NULL;

CREATE INDEX job_outbox_running_lease_idx
  ON job_outbox(lease_expires_at)
  WHERE status = 'running';

CREATE INDEX acquisition_run_observations_observation_idx
  ON acquisition_run_observations(observation_id);

CREATE INDEX acquisition_prospect_evidence_observation_idx
  ON acquisition_prospect_evidence(observation_id);

CREATE INDEX acquisition_runs_finished_idx
  ON acquisition_runs(finished_at)
  WHERE finished_at IS NOT NULL;

CREATE TABLE acquisition_source_policies (
  source_type text PRIMARY KEY,
  display_name text NOT NULL,
  contract_version integer NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  terms_url text,
  collection_method text NOT NULL,
  retention_days integer NOT NULL DEFAULT 180,
  per_run_request_limit integer NOT NULL DEFAULT 100,
  daily_request_limit integer NOT NULL DEFAULT 1000,
  respects_robots boolean NOT NULL DEFAULT true,
  configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT acquisition_source_policies_contract_ck CHECK (contract_version > 0),
  CONSTRAINT acquisition_source_policies_retention_ck CHECK (retention_days BETWEEN 1 AND 3650),
  CONSTRAINT acquisition_source_policies_budget_ck CHECK (
    per_run_request_limit > 0 AND daily_request_limit >= per_run_request_limit
  )
);

INSERT INTO acquisition_source_policies
  (source_type, display_name, contract_version, enabled, collection_method, retention_days,
   per_run_request_limit, daily_request_limit, configuration)
VALUES
  ('linkedin_jobs', 'LinkedIn public jobs', 1, true, 'public_provider', 180, 40, 400,
   '{"descriptionFetch":false}'::jsonb),
  ('company_website', 'Company website', 1, true, 'public_web', 180, 50, 500,
   '{"structuredDataOnly":true}'::jsonb),
  ('launch_feed', 'Approved launch and funding feeds', 1, false, 'api_or_rss', 365, 100, 1000,
   '{}'::jsonb),
  ('technical_stack', 'Public technical stack', 1, true, 'public_web', 180, 50, 500,
   '{}'::jsonb),
  ('crm_engagement', 'First-party CRM engagement', 1, true, 'first_party', 730, 500, 5000,
   '{}'::jsonb);

CREATE TABLE acquisition_source_states (
  source_type text PRIMARY KEY REFERENCES acquisition_source_policies(source_type),
  health_status text NOT NULL DEFAULT 'healthy',
  cooldown_until timestamptz,
  last_error text,
  request_count_day date,
  daily_request_count integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT acquisition_source_states_health_ck CHECK (
    health_status IN ('healthy', 'degraded', 'cooldown', 'disabled')
  ),
  CONSTRAINT acquisition_source_states_requests_ck CHECK (daily_request_count >= 0)
);

INSERT INTO acquisition_source_states (source_type)
SELECT source_type FROM acquisition_source_policies;

ALTER TABLE acquisition_campaigns
  ADD COLUMN model_version integer NOT NULL DEFAULT 1,
  ADD COLUMN current_revision_id text,
  ADD COLUMN legacy boolean NOT NULL DEFAULT true;

CREATE TABLE acquisition_campaign_revisions (
  id text PRIMARY KEY,
  campaign_id text NOT NULL REFERENCES acquisition_campaigns(id) ON DELETE CASCADE,
  revision_number integer NOT NULL,
  model_version integer NOT NULL,
  source_configuration jsonb NOT NULL DEFAULT '{}'::jsonb,
  market_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  icp_profile jsonb NOT NULL DEFAULT '{}'::jsonb,
  signal_packs jsonb NOT NULL DEFAULT '[]'::jsonb,
  eligibility_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  scoring_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  decision_policy jsonb NOT NULL DEFAULT '{}'::jsonb,
  policy_complete boolean NOT NULL DEFAULT true,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT acquisition_campaign_revisions_number_ck CHECK (revision_number > 0),
  CONSTRAINT acquisition_campaign_revisions_model_ck CHECK (model_version IN (1, 2))
);

CREATE UNIQUE INDEX acquisition_campaign_revisions_campaign_number_uq
  ON acquisition_campaign_revisions(campaign_id, revision_number);
CREATE INDEX acquisition_campaign_revisions_campaign_idx
  ON acquisition_campaign_revisions(campaign_id, created_at);

INSERT INTO acquisition_campaign_revisions (
  id, campaign_id, revision_number, model_version, source_configuration, market_policy,
  icp_profile, signal_packs, eligibility_policy, scoring_policy, decision_policy,
  policy_complete, created_by, created_at
)
SELECT
  'acqrev_legacy_' || id,
  id,
  1,
  1,
  jsonb_build_object(
    'sourceType', source_type,
    'searchTerms', search_terms,
    'locations', locations,
    'recencyHours', recency_hours,
    'perQueryLimit', per_query_limit
  ),
  jsonb_build_object('locations', locations, 'language', 'legacy_unspecified'),
  jsonb_build_object('sectorKey', sector_key),
  '[]'::jsonb,
  jsonb_build_object('requiredSignals', required_signals, 'excludedTerms', excluded_terms),
  jsonb_build_object(
    'version', 1,
    'weights', score_weights,
    'painCategories', pain_categories,
    'readyThreshold', ready_threshold,
    'reviewThreshold', review_threshold
  ),
  jsonb_build_object('dailyCap', daily_cap, 'dryRun', dry_run),
  false,
  created_by,
  created_at
FROM acquisition_campaigns;

UPDATE acquisition_campaigns
SET current_revision_id = 'acqrev_legacy_' || id;

ALTER TABLE acquisition_campaigns
  ADD CONSTRAINT acquisition_campaigns_current_revision_fk
  FOREIGN KEY (current_revision_id) REFERENCES acquisition_campaign_revisions(id);

CREATE TABLE acquisition_source_items (
  id text PRIMARY KEY,
  source_type text NOT NULL REFERENCES acquisition_source_policies(source_type),
  external_id text NOT NULL,
  canonical_url text NOT NULL,
  current_revision_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX acquisition_source_items_source_external_uq
  ON acquisition_source_items(source_type, external_id);
CREATE INDEX acquisition_source_items_current_revision_idx
  ON acquisition_source_items(current_revision_id);

CREATE TABLE acquisition_observation_revisions (
  id text PRIMARY KEY,
  source_item_id text NOT NULL REFERENCES acquisition_source_items(id) ON DELETE CASCADE,
  revision_number integer NOT NULL,
  payload_hash text NOT NULL,
  normalized_payload jsonb NOT NULL,
  source_published_at timestamptz,
  observed_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  language text,
  geography jsonb,
  query_provenance jsonb NOT NULL DEFAULT '[]'::jsonb,
  raw_payload_hash text,
  migrated_from_observation_id text REFERENCES acquisition_source_observations(id) ON DELETE SET NULL,
  CONSTRAINT acquisition_observation_revisions_number_ck CHECK (revision_number > 0)
);

CREATE UNIQUE INDEX acquisition_observation_revisions_item_number_uq
  ON acquisition_observation_revisions(source_item_id, revision_number);
CREATE UNIQUE INDEX acquisition_observation_revisions_item_hash_uq
  ON acquisition_observation_revisions(source_item_id, payload_hash);
CREATE INDEX acquisition_observation_revisions_published_idx
  ON acquisition_observation_revisions(source_published_at);

ALTER TABLE acquisition_source_items
  ADD CONSTRAINT acquisition_source_items_current_revision_fk
  FOREIGN KEY (current_revision_id) REFERENCES acquisition_observation_revisions(id);

INSERT INTO acquisition_source_items (
  id, source_type, external_id, canonical_url, created_at, updated_at
)
SELECT
  'acqitem_' || md5(source_type::text || ':' || external_id),
  source_type::text,
  external_id,
  job_url,
  created_at,
  updated_at
FROM acquisition_source_observations;

INSERT INTO acquisition_observation_revisions (
  id, source_item_id, revision_number, payload_hash, normalized_payload,
  source_published_at, observed_at, received_at, language, geography,
  query_provenance, raw_payload_hash, migrated_from_observation_id
)
SELECT
  'acqorev_' || md5(o.source_type::text || ':' || o.external_id || ':legacy'),
  'acqitem_' || md5(o.source_type::text || ':' || o.external_id),
  1,
  md5(jsonb_build_object(
    'externalId', o.external_id,
    'jobUrl', o.job_url,
    'jobTitle', o.job_title,
    'companyName', o.company_name,
    'companyUrl', o.company_url,
    'sourceCompanyId', o.source_company_id,
    'location', o.location,
    'publishedAt', o.published_at,
    'isRemote', o.is_remote,
    'jobType', o.job_type,
    'descriptionExcerpt', o.description_excerpt,
    'metadata', o.metadata
  )::text),
  jsonb_build_object(
    'externalId', o.external_id,
    'jobUrl', o.job_url,
    'jobTitle', o.job_title,
    'companyName', o.company_name,
    'normalizedCompanyName', o.normalized_company_name,
    'companyUrl', o.company_url,
    'sourceCompanyId', o.source_company_id,
    'location', o.location,
    'publishedAt', o.published_at,
    'isRemote', o.is_remote,
    'jobType', o.job_type,
    'descriptionExcerpt', o.description_excerpt,
    'metadata', o.metadata,
    'migration', 'latest_mutable_state'
  ),
  o.published_at,
  o.last_seen_at,
  o.updated_at,
  NULL,
  jsonb_build_object('raw', o.location),
  CASE WHEN o.metadata IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(o.metadata) END,
  NULL,
  o.id
FROM acquisition_source_observations o;

UPDATE acquisition_source_items i
SET current_revision_id = 'acqorev_' || md5(i.source_type || ':' || i.external_id || ':legacy');

CREATE TABLE acquisition_run_observation_revisions (
  run_id text NOT NULL REFERENCES acquisition_runs(id) ON DELETE CASCADE,
  revision_id text NOT NULL REFERENCES acquisition_observation_revisions(id),
  batch_id text REFERENCES acquisition_ingestion_batches(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, revision_id)
);

CREATE INDEX acquisition_run_observation_revisions_revision_idx
  ON acquisition_run_observation_revisions(revision_id);

INSERT INTO acquisition_run_observation_revisions (run_id, revision_id, created_at)
SELECT
  ro.run_id,
  'acqorev_' || md5(o.source_type::text || ':' || o.external_id || ':legacy'),
  ro.created_at
FROM acquisition_run_observations ro
INNER JOIN acquisition_source_observations o ON o.id = ro.observation_id;

CREATE TABLE acquisition_prospect_evidence_revisions (
  campaign_prospect_id text NOT NULL REFERENCES acquisition_campaign_prospects(id) ON DELETE CASCADE,
  revision_id text NOT NULL REFERENCES acquisition_observation_revisions(id),
  signal_contributions jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_prospect_id, revision_id)
);

CREATE INDEX acquisition_prospect_evidence_revisions_revision_idx
  ON acquisition_prospect_evidence_revisions(revision_id);

INSERT INTO acquisition_prospect_evidence_revisions (campaign_prospect_id, revision_id, created_at)
SELECT
  e.campaign_prospect_id,
  'acqorev_' || md5(o.source_type::text || ':' || o.external_id || ':legacy'),
  e.created_at
FROM acquisition_prospect_evidence e
INNER JOIN acquisition_source_observations o ON o.id = e.observation_id;

ALTER TABLE acquisition_runs
  ADD COLUMN campaign_revision_id text REFERENCES acquisition_campaign_revisions(id),
  ADD COLUMN delivery_state text NOT NULL DEFAULT 'collecting',
  ADD COLUMN expected_batch_count integer,
  ADD COLUMN acknowledged_batch_count integer NOT NULL DEFAULT 0,
  ADD COLUMN estimated_request_count integer NOT NULL DEFAULT 0,
  ADD COLUMN actual_request_count integer NOT NULL DEFAULT 0,
  ADD COLUMN worker_version text,
  ADD COLUMN spool_depth integer NOT NULL DEFAULT 0,
  ADD COLUMN oldest_spool_age_seconds integer NOT NULL DEFAULT 0,
  ADD COLUMN reconciled_late boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT acquisition_runs_delivery_state_ck CHECK (
    delivery_state IN ('collecting', 'delivery_pending', 'delivered', 'terminal', 'blocked')
  );

UPDATE acquisition_runs r
SET campaign_revision_id = c.current_revision_id
FROM acquisition_campaigns c
WHERE c.id = r.campaign_id;

CREATE INDEX acquisition_runs_campaign_revision_idx
  ON acquisition_runs(campaign_revision_id);

ALTER TABLE acquisition_ingestion_batches
  ADD COLUMN errors jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN acknowledged_at timestamptz NOT NULL DEFAULT now();

CREATE TABLE acquisition_identity_claims (
  id text PRIMARY KEY,
  prospect_company_id text NOT NULL REFERENCES acquisition_prospect_companies(id) ON DELETE CASCADE,
  claim_type text NOT NULL,
  normalized_value text NOT NULL,
  confidence text NOT NULL,
  revision_id text REFERENCES acquisition_observation_revisions(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true,
  manually_verified boolean NOT NULL DEFAULT false,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT acquisition_identity_claims_confidence_ck CHECK (
    confidence IN ('provisional', 'corroborated', 'strong', 'ambiguous')
  )
);

CREATE UNIQUE INDEX acquisition_identity_claims_unique_active_uq
  ON acquisition_identity_claims(prospect_company_id, claim_type, normalized_value)
  WHERE active = true;
CREATE INDEX acquisition_identity_claims_lookup_idx
  ON acquisition_identity_claims(claim_type, normalized_value)
  WHERE active = true;

INSERT INTO acquisition_identity_claims (
  id, prospect_company_id, claim_type, normalized_value, confidence,
  manually_verified, first_seen_at, last_seen_at
)
SELECT
  'acqclaim_' || md5(id || ':source_company_id'), id, 'linkedin_company_id',
  lower(source_company_id), 'strong', false, first_observed_at, last_observed_at
FROM acquisition_prospect_companies
WHERE source_company_id IS NOT NULL
UNION ALL
SELECT
  'acqclaim_' || md5(id || ':linkedin_url'), id, 'linkedin_company_url',
  lower(linkedin_company_url), 'strong', false, first_observed_at, last_observed_at
FROM acquisition_prospect_companies
WHERE linkedin_company_url IS NOT NULL
UNION ALL
SELECT
  'acqclaim_' || md5(id || ':domain'), id, 'verified_domain',
  lower(verified_domain), 'strong', true, first_observed_at, last_observed_at
FROM acquisition_prospect_companies
WHERE verified_domain IS NOT NULL
UNION ALL
SELECT
  'acqclaim_' || md5(id || ':name'), id, 'company_name',
  normalized_name, 'provisional', false, first_observed_at, last_observed_at
FROM acquisition_prospect_companies;

ALTER TABLE acquisition_campaign_prospects
  ADD COLUMN eligibility_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN identity_gate_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN commercial_priority integer NOT NULL DEFAULT 0,
  ADD COLUMN freshness_status text NOT NULL DEFAULT 'unknown',
  ADD COLUMN score_policy_version integer NOT NULL DEFAULT 1,
  ADD COLUMN scored_campaign_revision_id text REFERENCES acquisition_campaign_revisions(id),
  ADD COLUMN score_expires_at timestamptz,
  ADD COLUMN disposition_reason text,
  ADD COLUMN first_surfaced_at timestamptz,
  ADD COLUMN last_surfaced_at timestamptz,
  ADD CONSTRAINT acquisition_campaign_prospects_eligibility_ck CHECK (
    eligibility_status IN ('unknown', 'eligible', 'ineligible')
  ),
  ADD CONSTRAINT acquisition_campaign_prospects_identity_gate_ck CHECK (
    identity_gate_status IN ('unknown', 'passed', 'review', 'blocked')
  ),
  ADD CONSTRAINT acquisition_campaign_prospects_freshness_ck CHECK (
    freshness_status IN ('unknown', 'current', 'aging', 'stale')
  ),
  ADD CONSTRAINT acquisition_campaign_prospects_priority_ck CHECK (
    commercial_priority BETWEEN 0 AND 100
  );

UPDATE acquisition_campaign_prospects p
SET first_surfaced_at = surfaced_at,
    last_surfaced_at = surfaced_at,
    commercial_priority = score,
    scored_campaign_revision_id = c.current_revision_id
FROM acquisition_campaigns c
WHERE c.id = p.campaign_id;

CREATE INDEX acquisition_campaign_prospects_score_expiry_idx
  ON acquisition_campaign_prospects(score_expires_at)
  WHERE status IN ('queued', 'action_ready', 'needs_review');

CREATE TABLE acquisition_score_evaluations (
  id text PRIMARY KEY,
  campaign_prospect_id text NOT NULL REFERENCES acquisition_campaign_prospects(id) ON DELETE CASCADE,
  campaign_revision_id text NOT NULL REFERENCES acquisition_campaign_revisions(id),
  policy_version integer NOT NULL,
  eligibility_status text NOT NULL,
  identity_confidence text NOT NULL,
  commercial_priority integer NOT NULL,
  freshness_status text NOT NULL,
  contributions jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_revision_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  suggested_status acquisition_prospect_status NOT NULL,
  evaluated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  CONSTRAINT acquisition_score_evaluations_priority_ck CHECK (
    commercial_priority BETWEEN 0 AND 100
  )
);

CREATE INDEX acquisition_score_evaluations_prospect_idx
  ON acquisition_score_evaluations(campaign_prospect_id, evaluated_at);
CREATE INDEX acquisition_score_evaluations_revision_idx
  ON acquisition_score_evaluations(campaign_revision_id, evaluated_at);

CREATE TABLE acquisition_prospect_dispositions (
  id text PRIMARY KEY,
  campaign_prospect_id text NOT NULL REFERENCES acquisition_campaign_prospects(id) ON DELETE CASCADE,
  category text NOT NULL,
  notes text,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  reversed_at timestamptz,
  reversed_by text REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT acquisition_prospect_dispositions_category_ck CHECK (category IN (
    'good_fit_no_contact', 'good_fit_wrong_timing', 'not_icp', 'too_small_no_budget',
    'too_large_enterprise', 'competitor_agency', 'staffing_recruitment',
    'unsupported_market', 'duplicate_company', 'bad_identity', 'stale_evidence',
    'existing_relationship', 'legacy_unspecified'
  ))
);

CREATE INDEX acquisition_prospect_dispositions_prospect_idx
  ON acquisition_prospect_dispositions(campaign_prospect_id, created_at);

CREATE TABLE acquisition_health_alerts (
  id text PRIMARY KEY,
  alert_key text NOT NULL UNIQUE,
  campaign_id text REFERENCES acquisition_campaigns(id) ON DELETE CASCADE,
  source_type text REFERENCES acquisition_source_policies(source_type),
  threshold integer,
  resolved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
