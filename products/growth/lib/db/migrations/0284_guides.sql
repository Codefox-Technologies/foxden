-- Guides (the blog area, lib/guides/): a file people get by giving their address, its versions and a tool's held
-- changes. A guide takes requests when it is not archived, not switched off, and has a file. Its bytes live in the
-- suite's one file store (Library, through productObjectStore); Growth keeps the name, the kind, the size, the sha256
-- and who uploaded it. The requests themselves (guide_requests) come with the request route (0285).

CREATE TABLE guides (
  id text PRIMARY KEY,
  public_key text NOT NULL CONSTRAINT guides_public_key_key UNIQUE CONSTRAINT guides_public_key_check CHECK (public_key ~ '^[a-z0-9]{6,20}$'),
  name text NOT NULL CONSTRAINT guides_name_check CHECK (char_length(name) BETWEEN 1 AND 120),
  title text NOT NULL CONSTRAINT guides_title_check CHECK (char_length(title) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CONSTRAINT guides_description_check CHECK (char_length(description) <= 400),
  -- A picture from the image library (/api/public/images/<name>), or none.
  cover text NOT NULL DEFAULT '',
  -- What it asks beyond the address: first name, last name, company, each optional or required.
  fields jsonb NOT NULL DEFAULT '[]',
  button_label text NOT NULL DEFAULT 'Send me the guide' CONSTRAINT guides_button_check CHECK (char_length(button_label) BETWEEN 1 AND 40),
  after_message text NOT NULL DEFAULT '' CONSTRAINT guides_after_check CHECK (char_length(after_message) <= 300),
  email_line text NOT NULL DEFAULT '' CONSTRAINT guides_email_line_check CHECK (char_length(email_line) <= 400),
  -- The optional newsletter box: one of the company's sign-up forms, its topics and consent wording.
  form_id text REFERENCES forms(id),
  delivery text NOT NULL DEFAULT 'email' CONSTRAINT guides_delivery_check CHECK (delivery IN ('email', 'both')),
  -- The current guide_files row (its foreign key below, once that table exists).
  file_id text,
  captcha_until timestamptz,
  mail_held_until timestamptz,
  -- A guide a tool made while the hold was on takes no requests until a person turns it on, and the tool's ask.
  switched_off_at timestamptz,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT guides_ask_note_check CHECK (char_length(ask_note) <= 500),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  archived_by text REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX guides_list_idx ON guides (updated_at DESC, id DESC);
CREATE INDEX guides_waiting_idx ON guides (asked_at) WHERE asked_at IS NOT NULL;

-- Each file a guide has had, numbered; kept while the guide exists (a download already asked for gets the current one).
CREATE TABLE guide_files (
  id text PRIMARY KEY,
  guide_id text NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  number integer NOT NULL CONSTRAINT guide_files_number_check CHECK (number > 0),
  object_key text NOT NULL,
  name text NOT NULL CONSTRAINT guide_files_name_check CHECK (char_length(name) BETWEEN 1 AND 200),
  type text NOT NULL CONSTRAINT guide_files_type_check CHECK (type IN ('pdf', 'epub', 'docx', 'xlsx', 'pptx')),
  bytes bigint NOT NULL CONSTRAINT guide_files_bytes_check CHECK (bytes > 0 AND bytes <= 52428800),
  sha256 text NOT NULL CONSTRAINT guide_files_sha256_check CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  uploaded_by text REFERENCES users(id) ON DELETE SET NULL,
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  -- Filed into Library's Guides folder (a later, optional step).
  filed_at timestamptz,
  CONSTRAINT guide_files_number_key UNIQUE (guide_id, number)
);
ALTER TABLE guides ADD CONSTRAINT guides_file_fk FOREIGN KEY (file_id) REFERENCES guide_files(id);

-- A tool's change to what a live guide's visitors read (its file included), waiting for a person: form_changes' shape.
CREATE TABLE guide_changes (
  id text PRIMARY KEY,
  guide_id text NOT NULL REFERENCES guides(id) ON DELETE CASCADE,
  change jsonb NOT NULL,
  fields text[] NOT NULL,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz NOT NULL DEFAULT now(),
  ask_note text CONSTRAINT guide_changes_ask_note_check CHECK (char_length(ask_note) <= 500),
  answer text CONSTRAINT guide_changes_answer_check CHECK (answer IN ('released', 'sent_back', 'closed')),
  answered_by text REFERENCES users(id) ON DELETE SET NULL,
  answered_at timestamptz,
  answer_note text CONSTRAINT guide_changes_answer_note_check CHECK (char_length(answer_note) <= 300)
);
CREATE UNIQUE INDEX guide_changes_open_key ON guide_changes (guide_id) WHERE answered_at IS NULL;
CREATE INDEX guide_changes_waiting_idx ON guide_changes (asked_at) WHERE answered_at IS NULL;
