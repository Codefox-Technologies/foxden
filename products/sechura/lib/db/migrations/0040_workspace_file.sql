-- Sechura Work, 0040 (Phase 4 lane MT): the workspace file and managed templates
-- (PRD §7.1-7.2, §11.2).
--
--   identity_map             key → immutable id, for every configurable entity,
--                            forever (§7.2). Written by every applied change set
--                            (lib/config/identity.ts); a key is never mapped to a
--                            second id, so a purged field's key is never reused.
--   template_install         one install of a template package (§11.2): its
--                            namespace (`tpl.<namespace>.<key>`), the stored base
--                            (the template content accepted so far, and what the
--                            workspace looked like when it was accepted), the
--                            auto-apply switch (default on) and detach.
--   template_install_decline a decline asked for over a machine connection (O-57), which is a
--                            proposal: the waiting change set without that change
--   template_install_change  the install's ledger: one row per template change
--                            (an entity's creation, one property, an archive or a
--                            restore) with its state. A rejected change is not
--                            proposed again until the template changes it again
--                            (its signature changes with the template's value).
--   config_proposal.kind     gains 'template': the change sets an install or an
--                            upgrade proposes.
--   key CHECKs               widened for the workspace-level entities a template
--                            can own, so `tpl.<namespace>.<key>` fits. Keys inside
--                            a parent (fields, stages, views) stay plain: the
--                            parent carries the namespace. Only an install may
--                            create a `tpl.` key (lib/changesets/proposals.ts).
--   dashboard.key            a dashboard that is configuration (shared, made by a
--                            change set or a template) has a key; personal ones
--                            have none and are never in the file, like personal
--                            views.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written
-- so it can never evaluate to NULL.

CREATE TABLE identity_map (
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  kind          text NOT NULL CHECK (kind IN (
                  'object_type','field','stage','board','view','automation','approval_policy','sla_policy',
                  'calendar','recurrence_rule','document_template','email_template','dashboard')),
  -- The full key path: `job`, `job.amount`, `job.status.done`, `jobs`, `jobs:pipeline`, …
  key           text NOT NULL CHECK (char_length(key) BETWEEN 1 AND 300),
  entity_id     uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, kind, key),
  UNIQUE (kind, entity_id)
);

CREATE TABLE template_install (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  -- The template package's key (its file's `template.key`).
  template      text NOT NULL CHECK (template ~ '^[a-z][a-z0-9_]{0,30}$'),
  -- Keys are `tpl.<namespace>.<key>`. The template's key, or `<key>_<n>` when an earlier,
  -- detached install keeps that one reserved.
  namespace     text NOT NULL CHECK (namespace ~ '^[a-z][a-z0-9_]{0,30}$'),
  -- The template version whose content `base` holds (the last upgrade's target).
  version       text NOT NULL CHECK (char_length(version) BETWEEN 1 AND 40),
  -- { template: <the template file accepted so far, namespaced>,
  --   workspace: <entity path → property → value as the workspace showed it when accepted> }
  base          jsonb NOT NULL CHECK (jsonb_typeof(base) = 'object'),
  auto_apply    boolean NOT NULL DEFAULT true,
  installed_by  uuid NOT NULL REFERENCES principal(id),
  detached_at   timestamptz,
  detached_by   uuid REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, namespace),
  CONSTRAINT template_install_detach_pair CHECK ((detached_at IS NULL) = (detached_by IS NULL))
);
-- A template is installed at most once at a time; a detached install keeps its namespace.
CREATE UNIQUE INDEX template_install_live ON template_install (workspace_id, template) WHERE detached_at IS NULL;

CREATE TABLE template_install_change (
  install_id    uuid NOT NULL REFERENCES template_install(id) ON DELETE CASCADE,
  -- sha256 of the change (entity path, what changes, and the template's value).
  signature     text NOT NULL CHECK (signature ~ '^[0-9a-f]{64}$'),
  version       text NOT NULL,
  change        jsonb NOT NULL CHECK (jsonb_typeof(change) = 'object'),
  state         text NOT NULL CHECK (state IN ('pending','applied','rejected','unsupported')),
  proposal_id   uuid,
  created_at    timestamptz NOT NULL DEFAULT now(),
  decided_at    timestamptz,
  PRIMARY KEY (install_id, signature),
  -- The proposal that carries (or carried) it; a pending change always has one.
  CONSTRAINT template_change_pending_has_proposal CHECK (state <> 'pending' OR proposal_id IS NOT NULL)
);
CREATE INDEX template_install_change_proposal ON template_install_change (proposal_id) WHERE proposal_id IS NOT NULL;

-- O-57: one waiting change can be declined on its own. A person decides at once (the change is
-- rejected, the rest re-proposed); a machine connection only proposes: its decline is a change set
-- (the waiting one without that change), and only if people apply it is the change rejected and
-- the waiting set replaced.
CREATE TABLE template_install_decline (
  proposal_id   uuid PRIMARY KEY,
  install_id    uuid NOT NULL REFERENCES template_install(id) ON DELETE CASCADE,
  signature     text NOT NULL CHECK (signature ~ '^[0-9a-f]{64}$'),
  -- The waiting change set it would replace.
  replaces      uuid NOT NULL,
  asked_by      uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX template_install_decline_replaces ON template_install_decline (replaces);

ALTER TABLE config_proposal DROP CONSTRAINT config_proposal_kind_check;
ALTER TABLE config_proposal ADD CONSTRAINT config_proposal_kind_check CHECK (kind IN ('change_set','rollback','template'));

-- `tpl.<namespace>.<key>` for the workspace-level entities a template can own.
ALTER TABLE object_type DROP CONSTRAINT object_type_key_check;
ALTER TABLE object_type ADD CONSTRAINT object_type_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE board DROP CONSTRAINT board_key_check;
ALTER TABLE board ADD CONSTRAINT board_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE automation DROP CONSTRAINT automation_key_check;
ALTER TABLE automation ADD CONSTRAINT automation_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE business_calendar DROP CONSTRAINT business_calendar_key_check;
ALTER TABLE business_calendar ADD CONSTRAINT business_calendar_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE sla_policy DROP CONSTRAINT sla_policy_key_check;
ALTER TABLE sla_policy ADD CONSTRAINT sla_policy_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE recurrence_rule DROP CONSTRAINT recurrence_rule_key_check;
ALTER TABLE recurrence_rule ADD CONSTRAINT recurrence_rule_key_check CHECK (key IS NULL OR key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE document_template DROP CONSTRAINT document_template_key_check;
ALTER TABLE document_template ADD CONSTRAINT document_template_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE approval_policy DROP CONSTRAINT approval_policy_key_check;
ALTER TABLE approval_policy ADD CONSTRAINT approval_policy_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
ALTER TABLE email_template DROP CONSTRAINT email_template_key_check;
ALTER TABLE email_template ADD CONSTRAINT email_template_key_check CHECK (key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');

ALTER TABLE dashboard ADD COLUMN key text
  CHECK (key IS NULL OR key ~ '^(tpl\.[a-z][a-z0-9_]{0,30}\.)?[a-z][a-z0-9_]{0,62}$');
-- Only a shared dashboard is configuration.
ALTER TABLE dashboard ADD CONSTRAINT dashboard_key_shared CHECK (key IS NULL OR visibility = 'workspace');
CREATE UNIQUE INDEX dashboard_key_uq ON dashboard (workspace_id, key) WHERE key IS NOT NULL;
