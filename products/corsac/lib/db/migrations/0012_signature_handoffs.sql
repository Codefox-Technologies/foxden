-- 0012_signature_handoffs: sign on your phone. The desktop shows a QR code,
-- the phone draws the mark, and the desktop signer accepts or discards it.
--
-- THE THING THIS TABLE IS
-- A handoff row is a CAPABILITY, and a weak one on purpose. Anyone who can see
-- the desktop screen can photograph the QR — that is what a QR is for — so the
-- design assumes the code is public the moment it is drawn and puts the
-- security everywhere else:
--
--   * A resolved handoff can do exactly one thing: upload one PNG to one
--     field of one document. It cannot read the document, cannot sign, cannot
--     enumerate anything, and cannot be replayed once used.
--   * Nothing the phone sends is trusted as evidence. The ink it delivers is
--     a PROPOSAL. It becomes a signature only when the human in the verified
--     desktop session looks at it and accepts it.
--   * The phone never writes to the hash chain. Every audit event here is
--     appended by the desktop, with the desktop's actor.
--
--   pair_code       12 chars of the shared alphabet (~71 bits). The earlier
--                   design used 8; a per-IP rate limit was its only defence,
--                   and clientIp() reads the first unvalidated X-Forwarded-For
--                   hop, so an attacker rotates that header and the limiter
--                   never fires. Entropy has to carry this on its own.
--   failed_resolves DURABLE guess counter, per handoff, surviving restarts
--                   that lib/rate-limit.ts (in-process) does not. At the cap
--                   the row dies rather than the request being throttled.
--   png_sha256      the digest of the exact bytes accepted, so a reviewer can
--                   tie the chain entry to the image and to nothing else.
--   captured_at     the phone's own clock, read back into the audit payload.
--                   Without it the chain records when the DESKTOP committed,
--                   which is not when the ink was drawn.
--   captured_ip     self-reported by the phone and stored as CLAIM, never
--   captured_ua     promoted to an event actor. clientIp() is a header the
--                   caller controls; letting it into the actor slot would let
--                   a screen-photographer write their choice of IP into
--                   legally binding evidence.
--   state           pending -> captured -> consumed | discarded. A discarded
--                   row is kept, not deleted: a rejected forgery is a fact
--                   worth having, and purging it destroys the evidence that
--                   the human gate did its job.
CREATE TABLE signature_handoffs (
  id                 text PRIMARY KEY,
  document_id        text NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  recipient_id       text NOT NULL REFERENCES recipients(id) ON DELETE CASCADE,
  field_id           text NOT NULL REFERENCES fields(id) ON DELETE CASCADE,
  pair_code          text NOT NULL UNIQUE,
  state              text NOT NULL DEFAULT 'pending',
  signature_key      text,
  png_sha256         text,
  captured_at        timestamptz,
  captured_ip        text,
  captured_user_agent text,
  failed_resolves    integer NOT NULL DEFAULT 0,
  expires_at         timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE signature_handoffs
  ADD CONSTRAINT signature_handoffs_state_valid
  CHECK (state IN ('pending', 'captured', 'consumed', 'discarded'));

-- The desktop polls its own handoff by id; the phone resolves by pair code.
CREATE INDEX signature_handoffs_recipient_idx ON signature_handoffs (recipient_id);
CREATE INDEX signature_handoffs_expiry_idx ON signature_handoffs (expires_at);
