-- Library, 0026: signing a document in Corsac, as a step of a room's gate (docs/2026-10-30-library-design.md
-- §11.4; products/library/docs/corsac.md). Self-contained: it references rooms, gate steps, invitees and
-- users only.
--
-- `corsac_documents`: each document a "sign a document in Corsac" step made through the organisation
-- service identity's key, from a template the organisation shares: one per step for everyone (invitee_id
-- NULL, the named signatory signs for every invitee), or one per invitee when each person signs their own.
--
-- - **The live one** for a step and invitee is the one not superseded (a unique index). A configuration
--   that changes what the document is, a nomination, or the owner's "send a new document" supersedes it,
--   and the delivery lane voids it in Corsac. A done one is never superseded.
-- - **Its signatory** is named here as they were when it was made: an invitee, or a person an invitee
--   nominated (the room's owner switches nominating on). Only an invitee's own verified visit is shown
--   the link to sign.
-- - **What was asked of Corsac** (`request`: the title, every role's person, the field map's values) is
--   worked out once, when the document is asked for, so a retry sends the same body under the same
--   Idempotency-Key and the record says what the room filled in.
-- - **Library keeps only its own part** of the document's life: preparing (asked of the lane), sent,
--   failed (Corsac refused it, with why), superseded. What Corsac says of it (pending, completed, voided,
--   declined, expired, gone) is the step's state in `gate_states` (0025), fed by Corsac's webhooks and
--   reconciled by reading the document. Each webhook delivery is kept once in `gate_events`, under a key
--   taken from the signed body, which is what "already seen" means: a duplicate, a retry and a replay
--   of a captured body are absorbed there, and an older event never undoes a newer state.

CREATE TABLE corsac_documents (
  id                    text PRIMARY KEY,                           -- csd_
  organisation_id       text NOT NULL,
  room_id               text NOT NULL,
  step_id               text NOT NULL,
  invitee_id            text,                                       -- NULL: the step's document for everyone
  signatory_invitee_id  text,                                       -- the invitee who signs, when an invitee does
  signatory_name        text NOT NULL CHECK (length(signatory_name) BETWEEN 1 AND 200),
  signatory_email       text NOT NULL CHECK (signatory_email = lower(signatory_email) AND length(signatory_email) BETWEEN 3 AND 320),
  nominated_by          text,                                       -- the invitee who named the signatory, if one did
  status                text NOT NULL DEFAULT 'preparing' CHECK (status IN ('preparing','sent','failed','superseded')),
  corsac_document_id    text CHECK (length(corsac_document_id) BETWEEN 1 AND 200),
  corsac_recipient_id   text CHECK (length(corsac_recipient_id) BETWEEN 1 AND 200),  -- the signatory's recipient there
  template_id           text NOT NULL CHECK (length(template_id) BETWEEN 1 AND 200),
  request               jsonb NOT NULL CHECK (jsonb_typeof(request) = 'object'),
  test_mode             boolean NOT NULL DEFAULT false,
  last_error            text CHECK (length(last_error) <= 500),
  created_by            text,                                       -- the member whose act made it; NULL for a visitor's
  created_at            timestamptz NOT NULL DEFAULT now(),
  sent_at               timestamptz,
  superseded_at         timestamptz,
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, step_id) REFERENCES gate_steps (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, signatory_invitee_id) REFERENCES invitees (organisation_id, id) ON DELETE SET NULL (signatory_invitee_id),
  FOREIGN KEY (organisation_id, nominated_by) REFERENCES invitees (organisation_id, id) ON DELETE SET NULL (nominated_by),
  FOREIGN KEY (organisation_id, created_by) REFERENCES users (organisation_id, id),
  CONSTRAINT corsac_documents_sent CHECK (status <> 'sent' OR (corsac_document_id IS NOT NULL AND corsac_recipient_id IS NOT NULL AND sent_at IS NOT NULL)),
  CONSTRAINT corsac_documents_superseded CHECK ((status = 'superseded') = (superseded_at IS NOT NULL))
);
-- One live document per step and invitee (everyone's under NULL).
CREATE UNIQUE INDEX corsac_documents_live ON corsac_documents (step_id, invitee_id) NULLS NOT DISTINCT WHERE status <> 'superseded';
-- A webhook names Corsac's document: it finds at most one of ours.
CREATE UNIQUE INDEX corsac_documents_corsac_idx ON corsac_documents (corsac_document_id) WHERE corsac_document_id IS NOT NULL;
CREATE INDEX corsac_documents_room_idx ON corsac_documents (room_id, step_id);
