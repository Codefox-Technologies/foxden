-- Sechura Work, 0057: ai_step, the automation action (Phase 5 lane AS; PRD §8.4, §8.8, §9.4, §9.6;
-- rulings 61, 66, 69; O-21, O-23).
--
--   comment.ai_draft   an internal comment an ai_step posted as a draft (`output: { draft: comment }`).
--                      Shown marked "AI draft", drawn with links to this origin only, never client-
--                      visible (the CHECK below), never a mention (lib/ai/step/prompt.ts strips them).
--   ai_email_draft     an email an ai_step drafted (`output: { draft: email, to }`), held for a person
--                      to send. The model chose its words only: the recipients are the record's `to`
--                      field, read when a person sends it, as that person. One per effect (the
--                      committed attempt's draft, at least once). Sending is at most once with an
--                      uncertain state, like every other email (§8.8):
--                        held -> queued (a person pressed Send, in the app) -> sending -> sent | uncertain | failed
--                        held -> discarded
--                      `sent_to`: the addresses the person saw when they pressed Send (AS review AS-3).
--                      The worker sends only to those still in the field, so a later edit of the
--                      field can drop a recipient, never add one.
--   ai_value_mark      O-96 (AS review AS-1): a value an ai_step wrote, or an automation copied from
--                      AI text, carries the model, whether it was evaluated, and when. It holds
--                      until a person edits that field (read from record_event, so a person's write
--                      costs nothing extra). Every send_email and call_webhook that reads a marked
--                      value, from any automation, directly or through a lookup, rollup or formula,
--                      needs that automation's external-send opt-in and an evaluated model.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL. After the Phase 4 roles (0039) wl_app gets its grants through the default
-- privileges and wl_portal none: an AI draft is never the portal's to read.

ALTER TABLE comment ADD COLUMN ai_draft boolean NOT NULL DEFAULT false;
ALTER TABLE comment ADD CONSTRAINT comment_ai_draft_internal CHECK (NOT ai_draft OR visibility = 'internal');

CREATE TABLE ai_email_draft (
  id             uuid PRIMARY KEY,
  workspace_id   uuid NOT NULL REFERENCES workspace(id),
  record_id      uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  automation_id  uuid NOT NULL REFERENCES automation(id),
  run_id         uuid NOT NULL,
  -- The ai_step's effect id (`run:node:iteration`): one draft per effect, whatever the retries.
  effect_id      text NOT NULL UNIQUE CHECK (effect_id ~ '^[A-Za-z0-9:_.-]{1,200}$'),
  -- The email or person field of the record it goes to (configuration, never the model's).
  to_field_id    uuid NOT NULL REFERENCES field(id),
  subject        text NOT NULL CHECK (char_length(subject) BETWEEN 1 AND 200),
  body           text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 20000),
  -- As the model answered (O-21; a person reviews it, so any routed model may draft it).
  evaluated      boolean NOT NULL,
  model          text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 200),
  -- A person changed the subject or body before sending it.
  edited         boolean NOT NULL DEFAULT false,
  state          text NOT NULL DEFAULT 'held'
                 CHECK (state IN ('held', 'queued', 'sending', 'sent', 'uncertain', 'failed', 'discarded')),
  created_at     timestamptz NOT NULL DEFAULT now(),
  -- Who pressed Send or Discard, and when.
  decided_by     uuid REFERENCES principal(id),
  decided_at     timestamptz,
  recipients     integer CHECK (recipients IS NULL OR recipients BETWEEN 0 AND 20),
  error          text CHECK (error IS NULL OR char_length(error) <= 500),
  sent_to        text[] CHECK (sent_to IS NULL OR cardinality(sent_to) BETWEEN 1 AND 20),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ai_email_draft_decided CHECK ((state = 'held') = (decided_by IS NULL) AND (decided_by IS NULL) = (decided_at IS NULL))
);
CREATE INDEX ai_email_draft_record_idx ON ai_email_draft (record_id, created_at, id);

-- O-96: the AI-written mark, one per (record, field). `event_id` is the write that set it: a later
-- record_event touching the field by a person (member, guest or client) ends it.
CREATE TABLE ai_value_mark (
  record_id      uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  field_id       uuid NOT NULL REFERENCES field(id),
  workspace_id   uuid NOT NULL REFERENCES workspace(id),
  event_id       bigint NOT NULL,
  evaluated      boolean NOT NULL,
  model          text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 200),
  automation_id  uuid NOT NULL REFERENCES automation(id),
  run_id         uuid NOT NULL,
  written_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, field_id)
);
CREATE INDEX ai_value_mark_field_idx ON ai_value_mark (field_id);
CREATE INDEX ai_value_mark_workspace_idx ON ai_value_mark (workspace_id);
