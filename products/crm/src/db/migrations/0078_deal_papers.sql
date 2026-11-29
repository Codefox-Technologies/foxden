-- Paper pre-staged at the stage (play 17): the NDA, the SOW and the quote shell
-- Fennec prepares for a deal the moment it reaches a stage.
--
-- One row per deal and kind, and the UNIQUE constraint is the second of the
-- three idempotency layers the play asks for (the outbox key is the first,
-- Corsac's Idempotency-Key the third). Two NDAs on one deal is the failure that
-- costs trust, and a constraint is the only guard two concurrent rule firings
-- cannot both get past. A row in ANY state blocks another: a re-qualified deal
-- does not get a second NDA, and one whose NDA is signed certainly does not.
--
-- The row outlives what it points at on purpose. `proposal_id` and `task_id`
-- are SET NULL: a rep who deletes the quote shell has decided about it, and the
-- rule must not draw a new one the next time the deal passes the stage.
--
-- The subject columns (`subject*`) hold the NDA's purpose line / the SOW's
-- scope line and where they came from — the version, the evidence quoted and
-- the source ids — so a clause queried in six months can be reproduced.
-- `sent_subject` is the same line read back at Send, which is how "edited
-- before sending" is measured without an analytics build.
CREATE TABLE deal_papers (
  id text PRIMARY KEY,
  deal_id text NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
  kind text NOT NULL,
  status text NOT NULL DEFAULT 'preparing',
  template_id text,
  corsac_document_id text,
  proposal_id text REFERENCES proposals(id) ON DELETE SET NULL,
  task_id text REFERENCES tasks(id) ON DELETE SET NULL,
  contact_id text REFERENCES contacts(id) ON DELETE SET NULL,
  company_id text REFERENCES companies(id) ON DELETE SET NULL,
  attempt integer NOT NULL DEFAULT 1,
  prefill jsonb NOT NULL DEFAULT '{}'::jsonb,
  field_ids jsonb NOT NULL DEFAULT '{}'::jsonb,
  counterparty_recipient_id text,
  subject text,
  subject_confidence text,
  subject_evidence jsonb,
  subject_sources jsonb,
  subject_version text,
  sent_subject text,
  error text,
  prepared_at timestamptz,
  sent_at timestamptz,
  sent_by text REFERENCES users(id) ON DELETE SET NULL,
  completed_at timestamptz,
  failed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deal_papers_kind_ck CHECK (kind IN ('nda', 'sow', 'quote')),
  CONSTRAINT deal_papers_status_ck CHECK (status IN (
    'preparing', 'draft', 'sent', 'completed', 'declined', 'voided', 'expired', 'discarded', 'failed'
  )),
  CONSTRAINT deal_papers_deal_kind_key UNIQUE (deal_id, kind)
);

-- A Corsac document is one deal's paper, never two. Also how the signed-back
-- event finds its row without a search.
CREATE UNIQUE INDEX deal_papers_corsac_document_key
  ON deal_papers (corsac_document_id) WHERE corsac_document_id IS NOT NULL;

-- The nightly status sync and the "prepared but never sent" measure read only
-- the rows still in flight.
CREATE INDEX deal_papers_open_idx
  ON deal_papers (status) WHERE status IN ('preparing', 'draft', 'sent');

-- Who signs for us. A party block needs a named person and an address to bind
-- the "us" role to, and `brands` had neither: its name is the company, and its
-- sender is a mailbox, not a signatory. Per brand rather than per instance,
-- because the brand is what a pipeline — and so a deal — belongs to.
ALTER TABLE brands
  ADD COLUMN signatory_name text,
  ADD COLUMN signatory_title text,
  ADD COLUMN signatory_email text;
