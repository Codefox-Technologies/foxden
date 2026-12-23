-- The bounce mailbox (round A, delivery, DESIGN 6.4 and 8D, 4 Dec 2026): one per install, for a mail server that sends
-- no reports. Growth reads the bounce reports that come back to it over IMAP (TLS or STARTTLS, never in clear) and acts
-- only on what carries its signed reference. The password is sealed (`lib/delivery/box.ts`); the cursor is the folder's
-- UIDVALIDITY and the last UID read, committed with what was read.

CREATE TABLE bounce_mailboxes (
  id text PRIMARY KEY,
  address text NOT NULL CONSTRAINT bounce_mailboxes_address_check CHECK (char_length(address) <= 320),
  host text NOT NULL CONSTRAINT bounce_mailboxes_host_check CHECK (char_length(host) <= 255),
  port integer NOT NULL DEFAULT 993 CONSTRAINT bounce_mailboxes_port_check CHECK (port BETWEEN 1 AND 65535),
  security text NOT NULL DEFAULT 'tls' CONSTRAINT bounce_mailboxes_security_check CHECK (security IN ('tls', 'starttls')),
  username text NOT NULL CONSTRAINT bounce_mailboxes_username_check CHECK (char_length(username) <= 320),
  secret_box text NOT NULL,
  folder text NOT NULL DEFAULT 'INBOX' CONSTRAINT bounce_mailboxes_folder_check CHECK (char_length(folder) <= 200),
  after_read text NOT NULL DEFAULT 'move' CONSTRAINT bounce_mailboxes_after_read_check CHECK (after_read IN ('move', 'seen', 'delete')),
  move_to text NOT NULL DEFAULT 'Growth reports' CONSTRAINT bounce_mailboxes_move_to_check CHECK (char_length(move_to) <= 200),
  state text NOT NULL DEFAULT 'unchecked' CONSTRAINT bounce_mailboxes_state_check CHECK (state IN ('unchecked', 'reading', 'failing', 'unreadable')),
  state_words text,
  checked_at timestamptz,
  read_at timestamptz,
  uid_validity bigint,
  last_uid bigint NOT NULL DEFAULT 0,
  -- One read at a time: the run that holds the lease reads; another (the chain and Read now at once) does nothing.
  lease_until timestamptz,
  practice boolean NOT NULL DEFAULT false,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
-- One live mailbox per install.
CREATE UNIQUE INDEX bounce_mailboxes_one_live_key ON bounce_mailboxes ((true)) WHERE removed_at IS NULL;
ALTER TABLE bounce_reports ADD CONSTRAINT bounce_reports_mailbox_fk FOREIGN KEY (mailbox_id) REFERENCES bounce_mailboxes(id);
