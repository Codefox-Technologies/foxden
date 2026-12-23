-- A guide's requests (the blog area, lib/guides/): each time someone gave their address for a guide and was sent, or
-- was going to be sent, a link to download it. A request keeps no address, no browser string and no IP: the contact
-- holds the address, and a request is not consent (joining a newsletter is a separate, unticked box, recorded as a
-- form sign-up and named here). The names typed with it wait here until the person downloads, then fill only what the
-- contact has empty. Erasing a contact removes its requests; a guide's counts are read from them.
CREATE TABLE guide_requests (
  id text PRIMARY KEY,
  guide_id text NOT NULL REFERENCES guides(id),
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  -- The file current when it was asked for (a download already asked for gets the guide's current file).
  file_id text NOT NULL REFERENCES guide_files(id),
  -- Where it was asked: { kind: page | post | script | popup, id?, host }.
  via jsonb NOT NULL,
  signup_id text REFERENCES form_signups(id) ON DELETE SET NULL,
  answers jsonb NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'queued' CONSTRAINT guide_requests_state_check CHECK (state IN ('queued', 'mailed', 'not_mailable', 'failed', 'trap')),
  not_mailable text CONSTRAINT guide_requests_not_mailable_check CHECK (not_mailable IN ('bounced', 'complained', 'manual', 'fennec', 'held')),
  mails_sent integer NOT NULL DEFAULT 0,
  last_mailed_at timestamptz,
  mail_problem text CONSTRAINT guide_requests_mail_problem_check CHECK (char_length(mail_problem) <= 300),
  downloads integer NOT NULL DEFAULT 0 CONSTRAINT guide_requests_downloads_check CHECK (downloads >= 0),
  first_download_at timestamptz,
  last_download_at timestamptz,
  -- When the first download went to Fennec's timeline (lib/fennec/report.ts), for a contact mirrored from Fennec.
  fennec_told_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX guide_requests_guide_idx ON guide_requests (guide_id, created_at DESC, id DESC);
CREATE INDEX guide_requests_contact_idx ON guide_requests (contact_id, guide_id, created_at DESC);
CREATE INDEX guide_requests_fennec_idx ON guide_requests (first_download_at) WHERE fennec_told_at IS NULL AND first_download_at IS NOT NULL;

-- A contact a guide's request made: it holds the address until the person confirms a topic or downloads.
ALTER TABLE contacts DROP CONSTRAINT contacts_source_check;
ALTER TABLE contacts ADD CONSTRAINT contacts_source_check CHECK (source IN ('added', 'import', 'form', 'fennec', 'guide'));
