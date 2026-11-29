-- 0012_signature_handoffs: "sign on my phone" for the signature field.
--
-- A handoff row is a CAPABILITY, and a weak one on purpose — the same shape
-- Corsac's 0012 gave its ceremony. The pair code is public the moment the QR
-- is drawn (anyone who can see the screen can photograph it), so the row can
-- do exactly one thing: receive one PNG for one field of one draft. It cannot
-- read the draft, cannot answer, and cannot be replayed.
--
-- What the phone delivers is a PROPOSAL. The desktop session that minted the
-- code looks at it and either uploads it through the ordinary upload pipeline
-- (so admission, re-encode and quotas apply exactly as to a drawn mark) or
-- discards it. The bytes live here, inline, only for that decision: rows are
-- ten minutes old at most and the sweep removes them.

create table if not exists signature_handoffs (
  id               text primary key,
  response_id      text not null references responses(id) on delete cascade,
  field_id         text not null,
  pair_code        text not null unique,
  state            text not null default 'pending',   -- pending | captured | consumed | discarded
  png              bytea,
  captured_at      timestamptz,
  failed_resolves  integer not null default 0,
  expires_at       timestamptz not null,
  created_at       timestamptz not null default now()
);

create index if not exists signature_handoffs_response_idx on signature_handoffs (response_id);
create index if not exists signature_handoffs_expires_idx on signature_handoffs (expires_at) where state = 'pending';
