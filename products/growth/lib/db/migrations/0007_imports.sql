-- Growth, 0007: bringing a list in. An import is one or more CSV files (or a Mailchimp audience export) a member
-- uploaded, what each column means, the topic its people are subscribed to, and the member's word for where the list
-- came from. The worker runs it a page at a time (lib/audience/imports.ts): `next_row` is where the next page starts,
-- written in the same transaction as the page's contacts, so a worker that dies mid-page starts that page again and
-- adds nobody twice.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE imports (
  id text PRIMARY KEY,
  -- A plain CSV with its columns mapped, or Mailchimp's audience export, read without a mapping.
  kind text NOT NULL CONSTRAINT imports_kind_check CHECK (kind IN ('csv', 'mailchimp')),
  -- draft (uploaded, columns not confirmed), queued, running, done, failed.
  state text NOT NULL CONSTRAINT imports_state_check CHECK (state IN ('draft', 'queued', 'running', 'done', 'failed')),
  -- The files as stored (productObjectStore keys), each with its name, size, rows, headers and, for Mailchimp, which
  -- of its files it is. The first rows shown on the mapping screen ride here until the import starts.
  files jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- Each heading to the field it fills: { "E-mail": "email", "City": "attribute" }.
  mapping jsonb NOT NULL DEFAULT '{}'::jsonb,
  topic_id text REFERENCES topics(id),
  -- "Where did this list come from?", as the member answered it, and who confirmed that these people agreed to hear
  -- from the company, and when.
  source_statement text,
  confirmed_by text REFERENCES users(id) ON DELETE SET NULL,
  confirmed_at timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  total_rows integer NOT NULL DEFAULT 0,
  next_row integer NOT NULL DEFAULT 0,
  added integer NOT NULL DEFAULT 0,
  updated integer NOT NULL DEFAULT 0,
  unchanged integer NOT NULL DEFAULT 0,
  suppressed integer NOT NULL DEFAULT 0,
  skipped integer NOT NULL DEFAULT 0,
  -- How many contacts it subscribed to the topic (a part of added and updated, not a count of its own rows).
  subscribed integer NOT NULL DEFAULT 0,
  -- Each reason a row was skipped, with its count: { "no_email": 3, "bad_email": 1 }.
  skipped_reasons jsonb NOT NULL DEFAULT '{}'::jsonb,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);
CREATE INDEX imports_created_idx ON imports (created_at DESC, id DESC);

-- The rows an import could not take, each with its reason and its cells, for the problems file. At most 1,000 an
-- import (the count of all of them is `imports.skipped`).
CREATE TABLE import_problems (
  import_id text NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
  -- The file it is in (its place in `imports.files`) and its line there, the heading being line 1.
  file_index integer NOT NULL,
  line integer NOT NULL,
  reason text NOT NULL,
  -- The address the row carried, when it had one: an erase removes the problems that name it.
  normalized_email text,
  cells jsonb NOT NULL DEFAULT '[]'::jsonb,
  PRIMARY KEY (import_id, file_index, line)
);
CREATE INDEX import_problems_email_idx ON import_problems (normalized_email) WHERE normalized_email IS NOT NULL;
