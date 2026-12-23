-- Pages (review): a form is public too. While the hold is on, a tool's change to a live form's public parts (its words,
-- its consent sentence, its fields, its topics, where people go afterwards, the sites allowed, whether it confirms)
-- waits here for a person, as a page's or a link's ask does: the form stays as it was until a person releases the change
-- on the form's page, bound to what they saw (lib/forms/held-changes.ts). One open ask per form.

CREATE TABLE form_changes (
  id text PRIMARY KEY,
  form_id text NOT NULL REFERENCES forms (id) ON DELETE CASCADE,
  -- The public parts asked for, as the form's columns take them, checked when asked and again when released.
  change jsonb NOT NULL,
  fields text[] NOT NULL,
  asked_by text REFERENCES users (id) ON DELETE SET NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  ask_note text,
  answer text CONSTRAINT form_changes_answer_check CHECK (answer IN ('released', 'sent_back', 'closed')),
  answered_by text REFERENCES users (id) ON DELETE SET NULL,
  answered_at timestamptz,
  answer_note text
);
CREATE UNIQUE INDEX form_changes_open_key ON form_changes (form_id) WHERE answered_at IS NULL;
CREATE INDEX form_changes_waiting_idx ON form_changes (asked_at) WHERE answered_at IS NULL;
