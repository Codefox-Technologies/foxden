-- 0034_hosted_names_lease: a live hosted name holds a lease its box renews
-- (docs/2026-10-02-foxden-hosted-address.md §4 and §5).
--
-- The gap it closes: a server deleted outside foxden kept its
-- `<label>.hosted.codefox.ai` until a later claim for the same IPv4 replaced
-- it, so whoever the cloud handed that IP to next could get a certificate for
-- the name. Now a name goes live with a lease (seven days), the box renews it
-- with its release secret every few hours, and a lease that runs out is
-- released as `expired`, its records removed first. A deleted server stops
-- renewing, so its name lasts at most one lease.
--
-- Schema of record: `src/db/schema/hosted-names.ts`.
--
-- Additive in effect: two nullable columns, a fourth release reason, and the
-- live constraint widened to require a lease. Live names from before this
-- migration have no renewer on their box yet, so they get thirty days rather
-- than seven: long enough for their operator to run `foxden cloud create
-- --name <server>` again, which installs it. Never edit an applied migration;
-- add a new file instead.

ALTER TABLE hosted_names ADD COLUMN IF NOT EXISTS lease_expires_at timestamptz;
ALTER TABLE hosted_names ADD COLUMN IF NOT EXISTS renewed_at timestamptz;

UPDATE hosted_names SET lease_expires_at = now() + interval '30 days'
  WHERE status = 'live' AND lease_expires_at IS NULL;

ALTER TABLE hosted_names DROP CONSTRAINT IF EXISTS hosted_names_released_reason_ck;
ALTER TABLE hosted_names ADD CONSTRAINT hosted_names_released_reason_ck
  CHECK (released_reason IS NULL OR released_reason IN ('owner', 'superseded', 'takedown', 'expired'));

-- Live means proven, owned and leased.
ALTER TABLE hosted_names DROP CONSTRAINT IF EXISTS hosted_names_live_ck;
ALTER TABLE hosted_names ADD CONSTRAINT hosted_names_live_ck
  CHECK (status <> 'live' OR (verified_at IS NOT NULL AND release_secret_sha256 IS NOT NULL AND lease_expires_at IS NOT NULL));

-- The sweep reads live names whose lease has run out.
CREATE INDEX IF NOT EXISTS hosted_names_lease_idx ON hosted_names (lease_expires_at) WHERE status = 'live';
