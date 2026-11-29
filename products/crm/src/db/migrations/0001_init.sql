-- 0001_init: full V1 schema for the Codefox sales CRM.
-- Never edit an applied migration; add a new file instead.

-- ── Enums ────────────────────────────────────────────────────────────
CREATE TYPE user_role AS ENUM ('owner', 'member');
CREATE TYPE language AS ENUM ('ar', 'fr', 'en');
CREATE TYPE contact_source AS ENUM ('website', 'outbound', 'referral', 'import', 'manual');
CREATE TYPE activity_kind AS ENUM ('note', 'email_sent', 'email_event', 'meeting', 'call', 'stage_changed', 'task_done', 'system');
CREATE TYPE subject_type AS ENUM ('contact', 'deal', 'company');
CREATE TYPE deal_status AS ENUM ('open', 'won', 'lost');
CREATE TYPE email_status AS ENUM ('queued', 'sent', 'delivered', 'opened', 'clicked', 'bounced', 'failed');
CREATE TYPE enrollment_status AS ENUM ('active', 'completed', 'stopped');
CREATE TYPE job_status AS ENUM ('pending', 'running', 'done', 'failed', 'dead');
CREATE TYPE delivery_status AS ENUM ('pending', 'processed', 'skipped', 'failed');
CREATE TYPE rule_trigger AS ENUM ('deal_created', 'deal_stage_changed', 'deal_idle', 'deal_warmth_dropped', 'task_overdue', 'email_opened', 'email_clicked', 'email_bounced', 'contact_created');
CREATE TYPE analytics_event_type AS ENUM ('lead_captured', 'contact_created', 'deal_created', 'deal_stage_changed', 'deal_won', 'deal_lost', 'email_sent', 'email_opened', 'email_clicked', 'email_bounced', 'task_completed', 'sla_met', 'sla_breached', 'sequence_enrolled', 'sequence_completed', 'sequence_stopped');

-- ── Auth ─────────────────────────────────────────────────────────────
CREATE TABLE users (
  id text PRIMARY KEY,
  email text NOT NULL UNIQUE,
  name text NOT NULL,
  role user_role NOT NULL DEFAULT 'member',
  password_hash text NOT NULL,
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE auth_sessions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX auth_sessions_user_idx ON auth_sessions(user_id);

CREATE TABLE user_invitations (
  id text PRIMARY KEY,
  email text NOT NULL,
  name text,
  role user_role NOT NULL DEFAULT 'member',
  token_hash text NOT NULL UNIQUE,
  invited_by text REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX user_invitations_email_idx ON user_invitations(email);

CREATE TABLE push_subscriptions (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint text NOT NULL UNIQUE,
  p256dh text NOT NULL,
  auth text NOT NULL,
  failed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX push_subscriptions_user_idx ON push_subscriptions(user_id);

-- ── Brands, companies, contacts ──────────────────────────────────────
CREATE TABLE brands (
  id text PRIMARY KEY,
  slug text NOT NULL UNIQUE,
  name text NOT NULL,
  from_email text,
  from_name text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE companies (
  id text PRIMARY KEY,
  name text NOT NULL,
  normalized_name text,
  website text,
  phone text,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX companies_normalized_name_idx ON companies(normalized_name);

CREATE TABLE contacts (
  id text PRIMARY KEY,
  company_id text REFERENCES companies(id) ON DELETE SET NULL,
  first_name text NOT NULL,
  last_name text NOT NULL DEFAULT '',
  email text,
  normalized_email text,
  phone text,
  normalized_phone text,
  preferred_language language NOT NULL DEFAULT 'en',
  source contact_source NOT NULL DEFAULT 'manual',
  source_detail text,
  notes text,
  archived_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX contacts_normalized_email_uq ON contacts(normalized_email) WHERE normalized_email IS NOT NULL;
CREATE UNIQUE INDEX contacts_normalized_phone_uq ON contacts(normalized_phone) WHERE normalized_phone IS NOT NULL;
CREATE INDEX contacts_company_idx ON contacts(company_id);
CREATE INDEX contacts_source_idx ON contacts(source);

-- ── Pipelines & deals ────────────────────────────────────────────────
CREATE TABLE pipelines (
  id text PRIMARY KEY,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  position integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX pipelines_brand_idx ON pipelines(brand_id);

CREATE TABLE pipeline_stages (
  id text PRIMARY KEY,
  pipeline_id text NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL,
  position integer NOT NULL,
  is_won boolean NOT NULL DEFAULT false,
  is_lost boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX pipeline_stages_pipeline_slug_uq ON pipeline_stages(pipeline_id, slug);
CREATE INDEX pipeline_stages_pipeline_idx ON pipeline_stages(pipeline_id);

CREATE TABLE deals (
  id text PRIMARY KEY,
  pipeline_id text NOT NULL REFERENCES pipelines(id) ON DELETE CASCADE,
  stage_id text NOT NULL REFERENCES pipeline_stages(id),
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  company_id text REFERENCES companies(id) ON DELETE SET NULL,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  value_centimes bigint,
  currency text NOT NULL DEFAULT 'USD',
  expected_close date,
  status deal_status NOT NULL DEFAULT 'open',
  lost_reason text,
  won_at timestamptz,
  lost_at timestamptz,
  stage_entered_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz,
  idle_days integer NOT NULL DEFAULT 0,
  warmth_score integer NOT NULL DEFAULT 50,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deals_pipeline_idx ON deals(pipeline_id);
CREATE INDEX deals_stage_idx ON deals(stage_id);
CREATE INDEX deals_contact_idx ON deals(contact_id);
CREATE INDEX deals_company_idx ON deals(company_id);
CREATE INDEX deals_owner_idx ON deals(owner_id);
CREATE INDEX deals_status_idx ON deals(status);

-- ── Activities & tasks ───────────────────────────────────────────────
CREATE TABLE activities (
  id text PRIMARY KEY,
  kind activity_kind NOT NULL,
  subject_type subject_type NOT NULL,
  subject_id text NOT NULL,
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  deal_id text REFERENCES deals(id) ON DELETE CASCADE,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  title text NOT NULL,
  body text,
  participants jsonb,
  duration_minutes integer,
  outcome_summary text,
  follow_up_task_id text,
  payload jsonb,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX activities_subject_idx ON activities(subject_type, subject_id, occurred_at);
CREATE INDEX activities_contact_idx ON activities(contact_id);
CREATE INDEX activities_deal_idx ON activities(deal_id);

CREATE TABLE tasks (
  id text PRIMARY KEY,
  title text NOT NULL,
  body text,
  subject_type subject_type,
  subject_id text,
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  deal_id text REFERENCES deals(id) ON DELETE CASCADE,
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  due_at timestamptz,
  sla_kind text,
  escalated_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tasks_owner_idx ON tasks(owner_id);
CREATE INDEX tasks_due_idx ON tasks(due_at);
CREATE INDEX tasks_deal_idx ON tasks(deal_id);
CREATE INDEX tasks_contact_idx ON tasks(contact_id);

-- ── Messaging: templates, messages, sequences, rules ─────────────────
CREATE TABLE email_templates (
  id text PRIMARY KEY,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  language language NOT NULL,
  slug text NOT NULL,
  name text NOT NULL,
  subject text NOT NULL,
  body_html text NOT NULL,
  body_text text,
  version integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX email_templates_brand_lang_slug_uq ON email_templates(brand_id, language, slug);

CREATE TABLE email_messages (
  id text PRIMARY KEY,
  brand_id text NOT NULL REFERENCES brands(id),
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  deal_id text REFERENCES deals(id) ON DELETE SET NULL,
  template_id text REFERENCES email_templates(id) ON DELETE SET NULL,
  to_email text NOT NULL,
  subject text NOT NULL,
  body_html text NOT NULL,
  status email_status NOT NULL DEFAULT 'queued',
  resend_id text,
  error text,
  sent_at timestamptz,
  delivered_at timestamptz,
  opened_at timestamptz,
  clicked_at timestamptz,
  bounced_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX email_messages_contact_idx ON email_messages(contact_id);
CREATE INDEX email_messages_deal_idx ON email_messages(deal_id);
CREATE INDEX email_messages_resend_idx ON email_messages(resend_id);

CREATE TABLE sequences (
  id text PRIMARY KEY,
  brand_id text NOT NULL REFERENCES brands(id) ON DELETE CASCADE,
  name text NOT NULL,
  slug text NOT NULL UNIQUE,
  description text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sequence_steps (
  id text PRIMARY KEY,
  sequence_id text NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  position integer NOT NULL,
  template_slug text NOT NULL,
  delay_business_days integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX sequence_steps_seq_pos_uq ON sequence_steps(sequence_id, position);

CREATE TABLE sequence_enrollments (
  id text PRIMARY KEY,
  sequence_id text NOT NULL REFERENCES sequences(id) ON DELETE CASCADE,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  deal_id text REFERENCES deals(id) ON DELETE CASCADE,
  status enrollment_status NOT NULL DEFAULT 'active',
  current_step integer NOT NULL DEFAULT 0,
  next_run_at timestamptz,
  stop_reason text,
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sequence_enrollments_due_idx ON sequence_enrollments(status, next_run_at);
CREATE INDEX sequence_enrollments_contact_idx ON sequence_enrollments(contact_id);
CREATE INDEX sequence_enrollments_deal_idx ON sequence_enrollments(deal_id);

CREATE TABLE automation_rules (
  id text PRIMARY KEY,
  brand_id text REFERENCES brands(id) ON DELETE CASCADE,
  name text NOT NULL,
  trigger rule_trigger NOT NULL,
  conditions jsonb NOT NULL DEFAULT '{}',
  actions jsonb NOT NULL DEFAULT '[]',
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX automation_rules_trigger_idx ON automation_rules(trigger, enabled);

-- ── Ops: outbox, webhooks, audit, analytics ──────────────────────────
CREATE TABLE job_outbox (
  id text PRIMARY KEY,
  kind text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  run_at timestamptz NOT NULL DEFAULT now(),
  status job_status NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  idempotency_key text UNIQUE,
  last_error text,
  locked_at timestamptz,
  locked_by text,
  done_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX job_outbox_poll_idx ON job_outbox(status, run_at);

CREATE TABLE webhook_endpoints (
  id text PRIMARY KEY,
  source text NOT NULL UNIQUE,
  description text,
  enabled boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE webhook_deliveries (
  id text PRIMARY KEY,
  source text NOT NULL,
  idempotency_key text NOT NULL,
  payload jsonb NOT NULL,
  status delivery_status NOT NULL DEFAULT 'pending',
  error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz
);
CREATE UNIQUE INDEX webhook_deliveries_source_key_uq ON webhook_deliveries(source, idempotency_key);
CREATE INDEX webhook_deliveries_status_idx ON webhook_deliveries(status);

CREATE TABLE audit_events (
  id text PRIMARY KEY,
  actor_user_id text REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text NOT NULL,
  before jsonb,
  after jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_entity_idx ON audit_events(entity_type, entity_id);
CREATE INDEX audit_events_created_idx ON audit_events(created_at);

CREATE TABLE analytics_events (
  id text PRIMARY KEY,
  event_type analytics_event_type NOT NULL,
  brand_id text REFERENCES brands(id) ON DELETE SET NULL,
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  deal_id text REFERENCES deals(id) ON DELETE SET NULL,
  pipeline_id text REFERENCES pipelines(id) ON DELETE SET NULL,
  stage_id text REFERENCES pipeline_stages(id) ON DELETE SET NULL,
  payload jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX analytics_events_type_time_idx ON analytics_events(event_type, occurred_at);
