-- 0002_linkedin_company_acquisition: campaign-driven company prospecting.

CREATE TYPE acquisition_source_type AS ENUM ('linkedin_jobs');
CREATE TYPE acquisition_run_status AS ENUM ('running', 'succeeded', 'partial', 'throttled', 'failed', 'abandoned');
CREATE TYPE acquisition_identity_confidence AS ENUM ('provisional', 'corroborated', 'strong', 'ambiguous');
CREATE TYPE acquisition_prospect_status AS ENUM ('queued', 'action_ready', 'needs_review', 'rejected', 'accepted', 'dismissed', 'converted', 'archived');

CREATE TABLE acquisition_campaigns (
  id text PRIMARY KEY,
  name text NOT NULL,
  description text,
  brand_id text NOT NULL REFERENCES brands(id),
  target_pipeline_id text NOT NULL REFERENCES pipelines(id),
  default_owner_id text REFERENCES users(id) ON DELETE SET NULL,
  source_type acquisition_source_type NOT NULL DEFAULT 'linkedin_jobs',
  search_terms jsonb NOT NULL DEFAULT '[]',
  locations jsonb NOT NULL DEFAULT '[]',
  required_signals jsonb NOT NULL DEFAULT '[]',
  excluded_terms jsonb NOT NULL DEFAULT '[]',
  pain_categories jsonb NOT NULL DEFAULT '[]',
  recency_hours integer NOT NULL DEFAULT 168,
  per_query_limit integer NOT NULL DEFAULT 25,
  cadence_minutes integer NOT NULL DEFAULT 360,
  daily_cap integer NOT NULL DEFAULT 10,
  score_weights jsonb NOT NULL DEFAULT '{"campaignFit":30,"automationPain":25,"hiringIntensity":20,"recency":15,"identityQuality":10}',
  ready_threshold integer NOT NULL DEFAULT 70,
  review_threshold integer NOT NULL DEFAULT 45,
  enabled boolean NOT NULL DEFAULT false,
  dry_run boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  consecutive_failures integer NOT NULL DEFAULT 0,
  archived_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT acquisition_campaigns_recency_ck CHECK (recency_hours BETWEEN 1 AND 720),
  CONSTRAINT acquisition_campaigns_query_limit_ck CHECK (per_query_limit BETWEEN 1 AND 50),
  CONSTRAINT acquisition_campaigns_cadence_ck CHECK (cadence_minutes >= 30),
  CONSTRAINT acquisition_campaigns_daily_cap_ck CHECK (daily_cap BETWEEN 10 AND 25),
  CONSTRAINT acquisition_campaigns_thresholds_ck CHECK (review_threshold BETWEEN 0 AND 100 AND ready_threshold BETWEEN 0 AND 100 AND review_threshold < ready_threshold)
);
CREATE INDEX acquisition_campaigns_due_idx ON acquisition_campaigns(enabled, next_run_at);
CREATE INDEX acquisition_campaigns_brand_idx ON acquisition_campaigns(brand_id);
CREATE INDEX acquisition_campaigns_pipeline_idx ON acquisition_campaigns(target_pipeline_id);

CREATE TABLE acquisition_runs (
  id text PRIMARY KEY,
  campaign_id text NOT NULL REFERENCES acquisition_campaigns(id),
  campaign_snapshot jsonb NOT NULL,
  status acquisition_run_status NOT NULL DEFAULT 'running',
  worker_id text NOT NULL,
  lease_token_hash text NOT NULL,
  lease_expires_at timestamptz NOT NULL,
  last_heartbeat_at timestamptz NOT NULL,
  heartbeat_sequence integer NOT NULL DEFAULT -1,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  cooldown_until timestamptz,
  query_count integer NOT NULL DEFAULT 0,
  fetched_count integer NOT NULL DEFAULT 0,
  delivered_count integer NOT NULL DEFAULT 0,
  inserted_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  duplicate_count integer NOT NULL DEFAULT 0,
  invalid_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  error_code text,
  error_summary text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX acquisition_runs_campaign_started_idx ON acquisition_runs(campaign_id, started_at);
CREATE INDEX acquisition_runs_status_lease_idx ON acquisition_runs(status, lease_expires_at);
CREATE UNIQUE INDEX acquisition_runs_active_campaign_uq ON acquisition_runs(campaign_id) WHERE status = 'running';

CREATE TABLE acquisition_ingestion_batches (
  id text PRIMARY KEY,
  run_id text NOT NULL REFERENCES acquisition_runs(id) ON DELETE CASCADE,
  sequence integer NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  payload_hash text NOT NULL,
  inserted_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  duplicate_count integer NOT NULL DEFAULT 0,
  invalid_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX acquisition_batches_run_sequence_uq ON acquisition_ingestion_batches(run_id, sequence);

CREATE TABLE acquisition_source_observations (
  id text PRIMARY KEY,
  source_type acquisition_source_type NOT NULL,
  external_id text NOT NULL,
  job_url text NOT NULL,
  job_title text NOT NULL,
  company_name text NOT NULL,
  normalized_company_name text NOT NULL,
  company_url text,
  source_company_id text,
  location text NOT NULL,
  published_at timestamptz,
  is_remote boolean,
  job_type text,
  description_excerpt text,
  contract_version integer NOT NULL,
  metadata jsonb,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX acquisition_observations_source_external_uq ON acquisition_source_observations(source_type, external_id);
CREATE INDEX acquisition_observations_company_idx ON acquisition_source_observations(normalized_company_name);
CREATE INDEX acquisition_observations_published_idx ON acquisition_source_observations(published_at);

CREATE TABLE acquisition_run_observations (
  run_id text NOT NULL REFERENCES acquisition_runs(id) ON DELETE CASCADE,
  observation_id text NOT NULL REFERENCES acquisition_source_observations(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, observation_id)
);

CREATE TABLE acquisition_prospect_companies (
  id text PRIMARY KEY,
  display_name text NOT NULL,
  normalized_name text NOT NULL,
  verified_domain text,
  linkedin_company_url text,
  source_company_id text,
  identity_key text NOT NULL UNIQUE,
  identity_confidence acquisition_identity_confidence NOT NULL DEFAULT 'provisional',
  primary_location text,
  company_id text REFERENCES companies(id) ON DELETE SET NULL,
  first_observed_at timestamptz NOT NULL DEFAULT now(),
  last_observed_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX acquisition_prospect_companies_name_idx ON acquisition_prospect_companies(normalized_name);
CREATE INDEX acquisition_prospect_companies_company_idx ON acquisition_prospect_companies(company_id);
CREATE UNIQUE INDEX acquisition_prospect_companies_source_id_uq ON acquisition_prospect_companies(source_company_id) WHERE source_company_id IS NOT NULL;
CREATE UNIQUE INDEX acquisition_prospect_companies_domain_uq ON acquisition_prospect_companies(verified_domain) WHERE verified_domain IS NOT NULL;
CREATE UNIQUE INDEX acquisition_prospect_companies_linkedin_url_uq ON acquisition_prospect_companies(linkedin_company_url) WHERE linkedin_company_url IS NOT NULL;

CREATE TABLE acquisition_campaign_prospects (
  id text PRIMARY KEY,
  campaign_id text NOT NULL REFERENCES acquisition_campaigns(id),
  prospect_company_id text NOT NULL REFERENCES acquisition_prospect_companies(id),
  status acquisition_prospect_status NOT NULL DEFAULT 'needs_review',
  score integer NOT NULL DEFAULT 0,
  campaign_fit_score integer NOT NULL DEFAULT 0,
  automation_pain_score integer NOT NULL DEFAULT 0,
  hiring_intensity_score integer NOT NULL DEFAULT 0,
  recency_score integer NOT NULL DEFAULT 0,
  identity_quality_score integer NOT NULL DEFAULT 0,
  matched_terms jsonb NOT NULL DEFAULT '[]',
  excluded_terms jsonb NOT NULL DEFAULT '[]',
  score_explanation jsonb,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  accepted_company_id text REFERENCES companies(id) ON DELETE SET NULL,
  contact_finding_task_id text REFERENCES tasks(id) ON DELETE SET NULL,
  converted_deal_id text REFERENCES deals(id) ON DELETE SET NULL,
  review_notes text,
  decision_actor_id text REFERENCES users(id) ON DELETE SET NULL,
  first_qualified_at timestamptz,
  last_scored_at timestamptz,
  surfaced_at timestamptz,
  accepted_at timestamptz,
  dismissed_at timestamptz,
  converted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT acquisition_campaign_prospects_score_ck CHECK (score BETWEEN 0 AND 100)
);
CREATE UNIQUE INDEX acquisition_campaign_prospects_campaign_company_uq ON acquisition_campaign_prospects(campaign_id, prospect_company_id);
CREATE INDEX acquisition_campaign_prospects_inbox_idx ON acquisition_campaign_prospects(campaign_id, status, score);
CREATE INDEX acquisition_campaign_prospects_owner_idx ON acquisition_campaign_prospects(owner_id, status);

CREATE TABLE acquisition_prospect_evidence (
  campaign_prospect_id text NOT NULL REFERENCES acquisition_campaign_prospects(id) ON DELETE CASCADE,
  observation_id text NOT NULL REFERENCES acquisition_source_observations(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (campaign_prospect_id, observation_id)
);
