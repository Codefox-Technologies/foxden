-- Subscribe forms (lib/forms/): a company puts a sign-up on its website, or shares a link, and the people who sign up
-- arrive as contacts who verifiably agreed, with the evidence kept.
--
-- A form names what a person may join (one topic, or a few to choose from), what it asks beyond the address, the exact
-- consent wording it shows, whether the address must be confirmed by email (on by default), what happens after (a
-- message, or a redirect to an address on its own allowed sites), the tags it adds, and the sites that may embed it.
--
-- Each sign-up is a row: pending until its address is confirmed, confirmed, or expired when its link ran out. Its
-- evidence (the form, the wording shown, the time, the request's address and browser string) is kept here and never in
-- a tool's answer or a list; the address and browser string of a sign-up that was never confirmed are cleared when it
-- expires, and every sign-up goes with its contact when the contact is erased (the foreign key's cascade).

CREATE TABLE forms (
  id text PRIMARY KEY,
  -- The address's own part: /s/<public_key>. Random, and not the id, so a list of ids says nothing about the pages.
  public_key text NOT NULL CONSTRAINT forms_public_key_key UNIQUE,
  name text NOT NULL,
  -- What the page says at its top, and under it.
  title text NOT NULL,
  intro text NOT NULL DEFAULT '',
  button_label text NOT NULL DEFAULT 'Sign up',
  -- `one`: everyone who signs up joins topic_ids[1]; `choose`: the person ticks one or more of topic_ids.
  topic_mode text NOT NULL DEFAULT 'one' CONSTRAINT forms_topic_mode_check CHECK (topic_mode IN ('one', 'choose')),
  topic_ids text[] NOT NULL DEFAULT '{}',
  -- What it asks beyond the address: [{ "field": "first_name" | "last_name" | "company" | "attribute", "key"?, "label",
  -- "required" }].
  fields jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The consent wording shown beside the box a person ticks, kept exactly as written.
  consent_wording text NOT NULL,
  -- Confirm by email (double opt-in). Turning it off is a manager's.
  confirm boolean NOT NULL DEFAULT true,
  after_kind text NOT NULL DEFAULT 'message' CONSTRAINT forms_after_kind_check CHECK (after_kind IN ('message', 'redirect')),
  after_message text NOT NULL DEFAULT '',
  after_url text,
  tags text[] NOT NULL DEFAULT '{}',
  -- The sites (https origins) that may embed the form and post to it, and a redirect may go to.
  allowed_origins text[] NOT NULL DEFAULT '{}',
  -- Set when a burst of submits switches the captcha on by itself (when the server has captcha keys), until then.
  captcha_until timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  archived_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX forms_list_idx ON forms (updated_at DESC, id DESC);

CREATE TABLE form_signups (
  id text PRIMARY KEY,
  form_id text NOT NULL REFERENCES forms(id),
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  state text NOT NULL CONSTRAINT form_signups_state_check CHECK (state IN ('pending', 'confirmed', 'expired')),
  -- The topics this sign-up asked for.
  topic_ids text[] NOT NULL,
  -- What the person typed beyond the address, filled into the contact's empty fields once the address is confirmed.
  answers jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- The confirmation link's digest (sha256), while it may still be used.
  token_digest text,
  -- The proof: the form, the wording shown, the time, the request's address and browser string, how it was confirmed.
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Set when the address is on the do-not-mail list for a reason a form never lifts: nothing is mailed to it.
  not_mailable text CONSTRAINT form_signups_not_mailable_check CHECK (not_mailable IN ('bounced', 'complained', 'manual', 'fennec')),
  -- Confirmation emails queued for this sign-up (the limits count these), and when the last was.
  mails_sent integer NOT NULL DEFAULT 0,
  last_mailed_at timestamptz,
  -- Why the confirmation email could not go, when it could not (no mail service, no sender).
  mail_problem text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  confirmed_at timestamptz,
  expired_at timestamptz
);
-- One open sign-up per address per form: a second submit while it is pending is the same sign-up.
CREATE UNIQUE INDEX form_signups_pending_key ON form_signups (form_id, contact_id) WHERE state = 'pending';
CREATE INDEX form_signups_form_idx ON form_signups (form_id, created_at DESC, id DESC);
CREATE INDEX form_signups_contact_idx ON form_signups (contact_id);
CREATE INDEX form_signups_expiry_idx ON form_signups (expires_at) WHERE state = 'pending';
CREATE INDEX form_signups_created_idx ON form_signups (created_at);
