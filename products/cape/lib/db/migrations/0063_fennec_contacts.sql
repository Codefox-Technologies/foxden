-- Cape Calls — 0063: who Fennec has on a number, and calls placed from Fennec (plan 06 P3/P4, stage 9).
--
--  1. `contact_matches`: Fennec's answer for one client's number — at most five contacts (name, company, a link on
--     Fennec's origin, the owner's email, do-not-call). Asked by Cape's server when a call rings and before a dial,
--     never by a browser; read by the ringing card, the calls list and call detail, so no screen asks Fennec per row.
--     Fresh for 24 hours (`fetched_at`); `checked_at` is the last ask, answered or not, so a Fennec that is down is
--     asked again a minute later at most, and the last answer is shown meanwhile. The names are the call's personal
--     data: a number with no call of the client inside the recording retention goes, with its names.
--  2. `outbound_attempts.source` gains 'fennec': a call the agent placed from Fennec's "Call with Cape" (D26: the
--     console fills its dial sheet, the agent presses Call). `source_ref` is the Fennec contact id, so the call lands
--     on that exact contact. It passes the lawful-call admission like any dial-pad call.

CREATE TABLE contact_matches (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  e164 text NOT NULL,
  matches jsonb NOT NULL DEFAULT '[]'::jsonb,
  fetched_at timestamptz,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (client_id, e164),
  CONSTRAINT contact_matches_e164 CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT contact_matches_array CHECK (jsonb_typeof(matches) = 'array' AND jsonb_array_length(matches) <= 5)
);

ALTER TABLE outbound_attempts DROP CONSTRAINT outbound_attempts_source_check;
ALTER TABLE outbound_attempts ADD CONSTRAINT outbound_attempts_source_check CHECK (source IN ('dialpad', 'worklist', 'callback', 'list', 'fennec'));
ALTER TABLE outbound_attempts ADD CONSTRAINT outbound_attempts_fennec_ref CHECK (source <> 'fennec' OR source_ref ~ '^[A-Za-z0-9_.:-]{1,120}$');
