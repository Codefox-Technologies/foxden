-- Cape Calls — 0019: the voice driver seam (driver slice 0; DR §4.4, `05` ID-5).
--
-- Two pieces, neither of which changes what a call does:
--
--  1. `numbers.driver` — which voice driver a number belongs to. `05` ID-5: a
--     number belongs to one driver at a time, and an interaction is pinned to
--     the driver of the number it arrived on. Every existing number is a
--     Twilio number, which is the default. The CHECK names the drivers this
--     schema knows; "equals the instance's CAPE_VOICE_DRIVER" is enforced by
--     the app where a number is created or changed (`lib/admin/numbers.ts`),
--     because the database cannot see the instance's environment. One driver
--     per instance for now; the column leaves room for two without claiming it.
--
--  2. `member.left` observations carry a neutral `reasonClass` in their payload
--     (and the provider's raw reason as `providerReason`, an evidence label
--     only). The Twilio normaliser writes it from `ReasonParticipantLeft` from
--     now on; the engine reads it instead of re-parsing the raw callback. This
--     backfills rows normalised before the change, from the same raw bytes the
--     engine used to read (first value, as `URLSearchParams.get` took it), so a
--     contact re-classified by a late fact classifies exactly as before.
--     Twilio sends the value as a bare token; an erased or non-form payload
--     has none and is `unknown`, which is what the engine's read returned then.

ALTER TABLE numbers ADD COLUMN driver text NOT NULL DEFAULT 'twilio';
ALTER TABLE numbers ADD CONSTRAINT numbers_driver_check CHECK (driver IN ('twilio', 'telnyx'));

UPDATE observations o
SET payload = o.payload || jsonb_build_object(
  'reasonClass', CASE x.reason WHEN 'participant_updated_via_api' THEN 'api-redirect' WHEN 'participant_hung_up' THEN 'hung-up'
    ELSE CASE WHEN x.reason IS NULL OR x.reason = '' THEN 'unknown' ELSE 'other' END END,
  'providerReason', NULLIF(x.reason, ''))
FROM (
  SELECT o2.id, substring(encode(decode(r.body->>'bytes', 'base64'), 'escape') FROM '(?:^|&)ReasonParticipantLeft=([^&]*)') AS reason
  FROM observations o2
  JOIN raw_payloads r ON r.id = o2.raw_payload_ref
  WHERE o2.type = 'member.left' AND o2.ownership_state = 'attributed' AND NOT (o2.payload ? 'reasonClass')
    AND r.body ? 'bytes'
) x
WHERE o.id = x.id;

UPDATE observations
SET payload = payload || jsonb_build_object('reasonClass', 'unknown', 'providerReason', NULL)
WHERE type = 'member.left' AND ownership_state = 'attributed' AND NOT (payload ? 'reasonClass');
