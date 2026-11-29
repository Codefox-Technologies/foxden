-- 0026_hosted_names: free addresses for servers `foxden cloud` rents —
-- `<label>.hosted.codefox.ai` (docs/2026-10-02-foxden-hosted-address.md).
--
-- Schema of record: `src/db/schema/hosted-names.ts`, which carries the
-- reasoning. The short version: this is a ledger, not the records — the A
-- records live at the DNS provider (invariant 1). A name is tied to proven
-- control of an IPv4, not to an account: pending (challenge out) → live
-- (proven, records written) → released (owner, superseded or takedown).
-- Rows are never deleted, so a label is never reissued.
--
-- Nothing secret is stored in the clear: the challenge body and the release
-- secret are kept as SHA-256 hex only. The challenge token is a URL path
-- segment fetched over plain HTTP, not a credential.
--
-- Additive only: one new table, nothing existing touched. Never edit an
-- applied migration; add a new file instead.

CREATE TABLE IF NOT EXISTS hosted_names (
  id                    text PRIMARY KEY,
  label                 text NOT NULL UNIQUE,
  ipv4                  text NOT NULL,
  status                text NOT NULL DEFAULT 'pending',
  challenge_token       text NOT NULL UNIQUE,
  challenge_body_sha256 text NOT NULL,
  verify_attempts       integer NOT NULL DEFAULT 0,
  expires_at            timestamptz NOT NULL,
  release_secret_sha256 text,
  created_ip            text,
  created_at            timestamptz NOT NULL DEFAULT now(),
  verified_at           timestamptz,
  released_at           timestamptz,
  released_reason       text,

  CONSTRAINT hosted_names_status_ck CHECK (status IN ('pending', 'live', 'released')),
  CONSTRAINT hosted_names_released_reason_ck
    CHECK (released_reason IS NULL OR released_reason IN ('owner', 'superseded', 'takedown')),
  -- Each attempt is an outbound fetch to a caller-chosen address.
  CONSTRAINT hosted_names_attempts_ck CHECK (verify_attempts >= 0 AND verify_attempts <= 5),
  -- `<server name>-<4 letters>`: the server-name rule plus the suffix, no `--`.
  CONSTRAINT hosted_names_label_ck
    CHECK (label ~ '^[a-z][a-z0-9-]{1,26}[a-z0-9]-[a-z]{4}$' AND position('--' in label) = 0),
  -- Live means proven and owned.
  CONSTRAINT hosted_names_live_ck
    CHECK (status <> 'live' OR (verified_at IS NOT NULL AND release_secret_sha256 IS NOT NULL)),
  -- Released carries when and why; nothing else does.
  CONSTRAINT hosted_names_released_ck
    CHECK (status <> 'released' OR (released_at IS NOT NULL AND released_reason IS NOT NULL)),
  CONSTRAINT hosted_names_unreleased_ck
    CHECK (status = 'released' OR (released_at IS NULL AND released_reason IS NULL))
);

-- One live name per IPv4: a verified name replaces the other live name on its
-- address, and this makes "at most one" a database fact, not a race outcome.
CREATE UNIQUE INDEX IF NOT EXISTS hosted_names_live_ipv4_uq ON hosted_names (ipv4) WHERE status = 'live';
-- The weekly cap counts names verified in the last seven days.
CREATE INDEX IF NOT EXISTS hosted_names_verified_idx ON hosted_names (verified_at);
