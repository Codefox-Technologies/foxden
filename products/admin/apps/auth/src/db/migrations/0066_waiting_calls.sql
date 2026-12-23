-- 0066_waiting_calls: what an assistant asked to send outside the company, kept until a person decides.
--
-- A row is the exact call: the tool, its arguments, whom it acts for and over which connection. It holds no power. When
-- the person says yes, their access and the connection are read again and the call takes the gateway's ordinary path.
CREATE TABLE suite_waiting_calls (
  id text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES identities (id) ON DELETE CASCADE,
  key_id text NOT NULL REFERENCES mcp_api_keys (id) ON DELETE CASCADE,
  tool text NOT NULL,
  does text NOT NULL,
  arguments jsonb NOT NULL,
  -- One question for one call: the same tool and arguments asked again while it waits is the same row.
  fingerprint text NOT NULL,
  status text NOT NULL DEFAULT 'waiting',
  asked_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  decided_by text REFERENCES identities (id) ON DELETE SET NULL,
  answer text,
  CONSTRAINT suite_waiting_calls_status_ck CHECK (status IN ('waiting', 'running', 'done', 'failed', 'declined')),
  CONSTRAINT suite_waiting_calls_arguments_ck CHECK (jsonb_typeof(arguments) = 'object'),
  CONSTRAINT suite_waiting_calls_answer_ck CHECK (answer IS NULL OR char_length(answer) <= 2000)
);

CREATE UNIQUE INDEX suite_waiting_calls_open_uq ON suite_waiting_calls (identity_id, fingerprint) WHERE status = 'waiting';
CREATE INDEX suite_waiting_calls_person_idx ON suite_waiting_calls (identity_id, asked_at DESC);
