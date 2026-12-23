-- Sechura Work — 0023: approvals with internal approvers (PRD C20, §8.5). Lane AP.
--
-- Configuration:  approval_policy → approval_policy_version (immutable; published through a
--                 change set, behavioural). A request pins the version it started on.
-- Requests:       approval (one CAS `state`: open → approved | rejected | timed_out | cancelled),
--                 approval_generation (immutable snapshot of the approval-relevant fields + file
--                 checksums + summary, and its hash), approval_step (per generation),
--                 approval_assignment (who is asked, per generation and step; `requested_at` set
--                 once they are actually asked), approval_vote (bound to a generation).
-- Also:           approval_delegation (out of office), approval_link (external-approver magic
--                 links: built, switched off until Phase 4), notification kind `approval`.
--
-- Ruling 52 (participant access): a principal whose assignment on an OPEN approval's CURRENT
-- generation has been requested can read the approval's record. Nothing is stored for that: the
-- access scope derives it from these rows (lib/access/boards.ts), so closing the approval or
-- moving it to a new generation revokes it in the same commit.
--
-- NULL trap (spine §2): every CHECK over a nullable column can never evaluate to NULL.

CREATE TABLE approval_policy (
  id               uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  key              text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  object_type_id   uuid NOT NULL REFERENCES object_type(id),
  current_version  integer NOT NULL CHECK (current_version >= 1),
  archived_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);

CREATE TABLE approval_policy_version (
  policy_id         uuid NOT NULL REFERENCES approval_policy(id),
  version           integer NOT NULL CHECK (version >= 1),
  definition        jsonb NOT NULL,   -- validated PolicyDefinition, stored form (field keys checked, conditions in id form)
  config_revision   bigint NOT NULL,
  published_by      uuid NOT NULL REFERENCES principal(id),
  proposal_id       uuid,
  proposal_version  integer,
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (policy_id, version)
);

CREATE TABLE approval (
  id                 uuid PRIMARY KEY,
  workspace_id       uuid NOT NULL REFERENCES workspace(id),
  record_id          uuid NOT NULL REFERENCES record_index(id),
  object_type_id     uuid NOT NULL REFERENCES object_type(id),
  policy_id          uuid NOT NULL REFERENCES approval_policy(id),
  policy_version     integer NOT NULL,
  state              text NOT NULL CHECK (state IN ('open','approved','rejected','timed_out','cancelled')),
  generation         integer NOT NULL CHECK (generation >= 1),
  -- Who asked: a person, or an automation's service principal.
  requested_by       uuid NOT NULL REFERENCES principal(id),
  -- Identities that are never eligible on this request (the requester; separation of duties).
  requester_ids      uuid[] NOT NULL,
  -- Set when an automation's request_approval created it: one approval per effect (exactly once).
  run_id             uuid,
  effect_id          text UNIQUE,
  causal_root        text,
  depth              integer NOT NULL DEFAULT 0 CHECK (depth >= 0),
  remind_at          timestamptz NOT NULL,
  escalate_at        timestamptz NOT NULL,
  due_at             timestamptz NOT NULL,
  reminded_at        timestamptz,
  escalated_at       timestamptz,
  resolved_at        timestamptz,
  resolved_by        uuid REFERENCES principal(id),
  resolution_reason  text,
  created_at         timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (policy_id, policy_version) REFERENCES approval_policy_version(policy_id, version),
  CONSTRAINT approval_resolved_iff_closed CHECK ((state = 'open') = (resolved_at IS NULL)),
  CONSTRAINT approval_run_effect CHECK ((run_id IS NULL) = (effect_id IS NULL))
);
CREATE INDEX approval_record_open_idx ON approval (record_id) WHERE state = 'open';
-- One open request per record and policy.
CREATE UNIQUE INDEX approval_open_uq ON approval (record_id, policy_id) WHERE state = 'open';
CREATE INDEX approval_ws_idx ON approval (workspace_id, state, created_at);

CREATE TABLE approval_generation (
  approval_id   uuid NOT NULL REFERENCES approval(id),
  generation    integer NOT NULL CHECK (generation >= 1),
  hash          text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  snapshot      jsonb NOT NULL,      -- {fields: {key: value}, files: [{id, name, sha256}], summary}
  reason        text NOT NULL CHECK (reason IN ('started','edited')),
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (approval_id, generation)
);

CREATE TABLE approval_step (
  approval_id   uuid NOT NULL REFERENCES approval(id),
  generation    integer NOT NULL,
  ordinal       integer NOT NULL CHECK (ordinal >= 0),
  step_key      text NOT NULL,
  name          text NOT NULL,
  state         text NOT NULL CHECK (state IN ('pending','active','approved','declined','skipped')),
  min_approvals integer NOT NULL CHECK (min_approvals >= 1),
  ordering      text NOT NULL CHECK (ordering IN ('parallel','sequential')),
  activated_at  timestamptz,
  completed_at  timestamptz,
  PRIMARY KEY (approval_id, generation, ordinal),
  FOREIGN KEY (approval_id, generation) REFERENCES approval_generation(approval_id, generation)
);

CREATE TABLE approval_assignment (
  id              uuid PRIMARY KEY,
  approval_id     uuid NOT NULL REFERENCES approval(id),
  generation      integer NOT NULL,
  ordinal         integer NOT NULL,
  principal_id    uuid NOT NULL REFERENCES principal(id),
  kind            text NOT NULL CHECK (kind IN ('required','optional','comment_only')),
  position        integer NOT NULL,
  -- A delegate's row names whom it stands in for; its vote counts as that identity's.
  delegated_from  uuid REFERENCES principal(id),
  source          text NOT NULL CHECK (source IN ('policy','escalation','delegation')),
  requested_at    timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (approval_id, generation, ordinal) REFERENCES approval_step(approval_id, generation, ordinal),
  CONSTRAINT approval_assignment_delegate CHECK ((source = 'delegation') = (delegated_from IS NOT NULL)),
  UNIQUE (approval_id, generation, ordinal, principal_id)
);
-- The participant-grant lookup (one per access scope).
CREATE INDEX approval_assignment_principal_idx ON approval_assignment (principal_id, approval_id) WHERE requested_at IS NOT NULL;

CREATE TABLE approval_vote (
  id             uuid PRIMARY KEY,
  approval_id    uuid NOT NULL REFERENCES approval(id),
  generation     integer NOT NULL,
  ordinal        integer NOT NULL,
  voter_id       uuid NOT NULL REFERENCES principal(id),
  on_behalf_of   uuid REFERENCES principal(id),
  assignment_kind text NOT NULL CHECK (assignment_kind IN ('required','optional','comment_only')),
  decision       text NOT NULL CHECK (decision IN ('approve','reject','comment')),
  comment        text CHECK (comment IS NULL OR char_length(comment) <= 4000),
  channel        text NOT NULL,
  via_link       boolean NOT NULL DEFAULT false,
  created_at     timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (approval_id, generation, ordinal) REFERENCES approval_step(approval_id, generation, ordinal),
  CONSTRAINT approval_vote_comment_only CHECK (assignment_kind <> 'comment_only' OR decision = 'comment')
);
-- One vote per eligible identity per step (a delegate's vote is its delegator's) — and per voter.
CREATE UNIQUE INDEX approval_vote_identity_uq ON approval_vote (approval_id, generation, ordinal, COALESCE(on_behalf_of, voter_id)) WHERE decision <> 'comment';
CREATE UNIQUE INDEX approval_vote_voter_uq ON approval_vote (approval_id, generation, ordinal, voter_id) WHERE decision <> 'comment';
CREATE INDEX approval_vote_gen_idx ON approval_vote (approval_id, generation);

-- Out of office: while active, a newly asked approver's delegate is asked too (if eligible).
CREATE TABLE approval_delegation (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  principal_id  uuid NOT NULL REFERENCES principal(id),
  delegate_id   uuid NOT NULL REFERENCES principal(id),
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  created_by    uuid NOT NULL REFERENCES principal(id),
  revoked_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  CHECK (principal_id <> delegate_id),
  CHECK (ends_at > starts_at)
);
CREATE INDEX approval_delegation_principal_idx ON approval_delegation (principal_id) WHERE revoked_at IS NULL;

-- External approvers (§8.5): a single-purpose link scoped to one approval, generation, approver
-- and action. Only sha256(token) is stored. It dies with its generation, on resolution, when
-- used, when revoked, or at expiry. Founder ruling 4 (1 Oct): built now, OFF until Phase 4.
CREATE TABLE approval_link (
  id            text PRIMARY KEY CHECK (id ~ '^[0-9a-f]{64}$'),
  approval_id   uuid NOT NULL REFERENCES approval(id),
  generation    integer NOT NULL,
  principal_id  uuid NOT NULL REFERENCES principal(id),
  action        text NOT NULL CHECK (action IN ('approve','reject')),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  revoked_at    timestamptz,
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (approval_id, generation) REFERENCES approval_generation(approval_id, generation)
);

-- ── notifications: approval requested / re-requested / reminded / resolved ───
ALTER TABLE notification DROP CONSTRAINT notification_kind_check;
ALTER TABLE notification ADD CONSTRAINT notification_kind_check
  CHECK (kind IN ('mention','assigned','comment_on_followed','stage_changed_on_followed','automation','approval'));
ALTER TABLE notification ADD COLUMN approval_ref text;
ALTER TABLE notification ADD CONSTRAINT notification_approval_shape
  CHECK ((kind = 'approval') = (approval_ref IS NOT NULL AND message IS NOT NULL AND actor_id IS NOT NULL));
DROP INDEX notification_event_uq;
CREATE UNIQUE INDEX notification_event_uq ON notification (recipient_id, event_id) WHERE effect_id IS NULL AND approval_ref IS NULL;
CREATE UNIQUE INDEX notification_approval_uq ON notification (recipient_id, approval_ref) WHERE approval_ref IS NOT NULL;
