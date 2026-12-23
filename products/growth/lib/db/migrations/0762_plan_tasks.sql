-- A task has its own record. Its plan membership is made with it, in the same transaction.
ALTER TABLE plan_items DROP CONSTRAINT plan_items_object_kind_check;
ALTER TABLE plan_items ADD CONSTRAINT plan_items_object_kind_check
  CHECK (object_kind IN ('campaign', 'journey', 'post', 'page', 'form', 'blog_post', 'short_link', 'sequence', 'task'));

CREATE TABLE plan_task_kinds (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz
);
CREATE UNIQUE INDEX plan_task_kinds_live_key ON plan_task_kinds (lower(name)) WHERE archived_at IS NULL;

CREATE TABLE plan_tasks (
  id text PRIMARY KEY,
  kind_id text NOT NULL REFERENCES plan_task_kinds(id),
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  instructions text NOT NULL DEFAULT '' CHECK (char_length(instructions) <= 4000),
  facts text NOT NULL DEFAULT '' CHECK (char_length(facts) <= 4000),
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  due_at timestamptz,
  reminded_at timestamptz,
  reminder_mail_claimed_at timestamptz,
  proof_required boolean NOT NULL DEFAULT false,
  person_only boolean NOT NULL DEFAULT false,
  proof_url text CHECK (proof_url IS NULL OR (char_length(proof_url) <= 2000 AND proof_url ~ '^https://')),
  state text NOT NULL DEFAULT 'todo' CHECK (state IN ('todo', 'done', 'skipped')),
  finished_by text REFERENCES users(id) ON DELETE SET NULL,
  finished_at timestamptz,
  short_link_id text UNIQUE REFERENCES short_links(id),
  version integer NOT NULL DEFAULT 1,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state = 'todo') = (finished_at IS NULL)),
  CHECK (state <> 'todo' OR finished_by IS NULL),
  CHECK (state = 'done' OR proof_url IS NULL),
  CHECK (state <> 'done' OR NOT proof_required OR proof_url IS NOT NULL)
);
CREATE INDEX plan_tasks_due_idx ON plan_tasks (due_at);
CREATE INDEX plan_tasks_owner_idx ON plan_tasks (owner_id, due_at) WHERE state = 'todo';
