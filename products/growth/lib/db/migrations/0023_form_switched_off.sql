-- A form a tool makes while the hold is on is made switched off: it takes no sign-ups, its page says sign-ups are
-- paused, and no sitemap lists it, until a person turns it on on its page (lib/forms/switched-off.ts). The tool's ask
-- (who, when, the note) is kept beside it and listed in Waiting for you; sent back, it stays switched off with no ask.
-- A person's own new form, and every form made before this, is on (switched_off_at NULL).

ALTER TABLE forms
  ADD COLUMN switched_off_at timestamptz,
  ADD COLUMN asked_by text REFERENCES users (id) ON DELETE SET NULL,
  ADD COLUMN asked_at timestamptz,
  ADD COLUMN ask_note text,
  ADD CONSTRAINT forms_ask_only_off_check CHECK (asked_at IS NULL OR switched_off_at IS NOT NULL);
CREATE INDEX forms_waiting_idx ON forms (asked_at) WHERE asked_at IS NOT NULL;
