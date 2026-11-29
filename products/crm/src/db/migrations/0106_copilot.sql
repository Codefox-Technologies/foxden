-- The CRM Copilot's chat history (Corwin, 7 Oct; Pulse FNC-218).
--
-- The copilot adds no CRM data of its own: everything it reads or changes goes
-- through the MCP tools as the signed-in person. What it keeps is the
-- conversation, so a person can come back to a chat, and so a change it
-- proposed can be confirmed once, by the person it was proposed to.
--
-- A thread belongs to one person and only they read it. A message is either
-- the person's or the copilot's; the copilot's carries the tool steps it took
-- (tool, label, status, ms) and, when it proposed a change, the proposal
-- (tool, args, summary, status, result). `screen` is what the person was
-- looking at when they wrote, as the panel sent it.
--
-- Only adds two empty tables. To undo on a test database:
-- DROP TABLE copilot_messages; DROP TABLE copilot_threads; production rolls
-- back the image instead.
CREATE TABLE copilot_threads (
  id text PRIMARY KEY,
  -- Users are never hard-deleted; CASCADE is for a test database's cleanup.
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- The thread list: one person's, newest first.
CREATE INDEX copilot_threads_user_updated_idx ON copilot_threads (user_id, updated_at DESC);

CREATE TABLE copilot_messages (
  id text PRIMARY KEY,
  thread_id text NOT NULL REFERENCES copilot_threads(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('user', 'assistant')),
  content text NOT NULL,
  steps jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(steps) = 'array'),
  -- status: pending, running (claimed by the confirm that runs it), done,
  -- cancelled or failed. Checked by the copilot service, not here.
  proposal jsonb CHECK (proposal IS NULL OR jsonb_typeof(proposal) = 'object'),
  screen jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX copilot_messages_thread_idx ON copilot_messages (thread_id, created_at, id);
