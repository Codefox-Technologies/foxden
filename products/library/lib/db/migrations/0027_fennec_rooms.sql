-- Library, 0027: Fennec deal rooms (docs/fennec-rooms.md; phase 2). A room linked to a Fennec deal
-- (`rooms.fennec_deal_id`, 0023) asks Fennec about it, on `@codefox/shared/contracts/library-fennec.ts`,
-- and tells Fennec what happens in the room. Self-contained: it references organisations, rooms and gate
-- steps only. (The plan's 0026 is the Corsac signing stream's.)
--
-- 1. **What Library last read of a room's deal**, so a room's page and its look never wait on Fennec: the
--    deal's title, its page in Fennec, its company, and the company's brand kit (its colour and a logo
--    Fennec holds as an image), read when the room is made from the deal and again when its owner asks.
--    A room whose look source is `fennec` wears this copy.
-- 2. **What the deal's own document said when the gate last asked**, per step: its kind's word, whether
--    the deal's pipeline lists its signed step (when it does not, the step follows the paper's own state,
--    and the gate's editor says so), and whom the paper is for, the signatory, who alone is handed its
--    signing link. Whether it is signed is not here: that is the step's state (`gate_states`, 0025),
--    which only Fennec's answers move.

CREATE TABLE fennec_rooms (
  organisation_id  text NOT NULL,
  room_id          text NOT NULL,
  deal_id          text NOT NULL,
  deal_title       text,
  deal_url         text,
  company_id       text,
  company_name     text,
  accent           text CHECK (accent IS NULL OR accent ~ '^#[0-9a-f]{6}$'),
  logo             bytea,
  logo_type        text CHECK (logo_type IS NULL OR logo_type IN ('image/png','image/jpeg','image/webp')),
  logo_sha256      text CHECK (logo_sha256 IS NULL OR logo_sha256 ~ '^[0-9a-f]{64}$'),
  read_at          timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, room_id),
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE,
  CONSTRAINT fennec_rooms_logo_whole CHECK ((logo IS NULL) = (logo_type IS NULL) AND (logo IS NULL) = (logo_sha256 IS NULL))
);

CREATE TABLE fennec_gate_documents (
  organisation_id   text NOT NULL,
  step_id           text NOT NULL,
  room_id           text NOT NULL,
  deal_id           text NOT NULL,
  kind              text NOT NULL,
  kind_label        text,                                      -- NULL: the deal's pipeline does not offer the kind
  signed_step       text NOT NULL,
  milestone_listed  boolean NOT NULL,
  signatory_name    text,
  signatory_email   text,
  paper_status      text,
  read_at           timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organisation_id, step_id),
  FOREIGN KEY (organisation_id, step_id) REFERENCES gate_steps (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, room_id) REFERENCES rooms (organisation_id, id) ON DELETE CASCADE
);
