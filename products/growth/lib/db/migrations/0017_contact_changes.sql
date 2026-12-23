-- A change to every contact a filter matches (lib/audience/bulk.ts): the Contacts list's "select everyone this filter
-- matches", and `change_contacts_matching`. Up to a thousand contacts are changed at once; more than that is this row
-- and a job (`contacts.change`) that works through them a thousand at a time by contact id, keeping how far it has got,
-- and tells the person in the bell when it is done.
--
-- `filter` is the list's filter as the person had it, `change` what to do (tags, a topic, archive), each as the tool
-- would take them. `matched` is how many the filter matched when it started; `read` how many it has gone through,
-- `changed` how many that changed, `in_fennec` how many it left because Fennec manages them (archive and restore only).

CREATE TABLE contact_changes (
  id text PRIMARY KEY,
  kind text NOT NULL CONSTRAINT contact_changes_kind_check CHECK (kind IN ('tag', 'untag', 'subscribe', 'unsubscribe', 'archive', 'restore')),
  filter jsonb NOT NULL,
  change jsonb NOT NULL,
  state text NOT NULL DEFAULT 'running' CONSTRAINT contact_changes_state_check CHECK (state IN ('running', 'done', 'failed')),
  matched integer NOT NULL,
  read integer NOT NULL DEFAULT 0,
  changed integer NOT NULL DEFAULT 0,
  in_fennec integer NOT NULL DEFAULT 0,
  cursor text,
  error text,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);

CREATE INDEX contact_changes_running_idx ON contact_changes (created_at DESC) WHERE state = 'running';
