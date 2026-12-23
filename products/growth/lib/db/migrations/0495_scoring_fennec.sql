-- Scoring (lib/scoring/fennec.ts): the clears Fennec is owed for people whose score went with them (an erase, an
-- objection). Named by Fennec's own contact id alone, so an erased person leaves no row naming them in Growth.
CREATE TABLE fennec_score_clears (
  fennec_contact_id text PRIMARY KEY CONSTRAINT fennec_score_clears_id_check CHECK (char_length(fennec_contact_id) BETWEEN 1 AND 100),
  queued_at timestamptz NOT NULL DEFAULT now()
);
