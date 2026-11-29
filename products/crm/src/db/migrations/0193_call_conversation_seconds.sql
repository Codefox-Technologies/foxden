-- A pickup is not a conversation (Bastian, 23 Oct). Calls of 40 to 45 seconds
-- were moving leads to Contacted without reaching the person: ringing, a
-- voicemail box and Apple's call screening all pick up, and CloudTalk counts
-- that as talk time. Two changes.
--
-- 1. calls.outcome_by_hand: a person chose the outcome (a call logged in
--    Fennec, or an outcome somebody changed). `call_connected` without it is
--    only a pickup and is judged by talk time (`isConnectedCall`,
--    `connectedCallSql`); with it, it is the person's word. Filled in for the
--    calls logged by hand, and for those whose outcome is the one a person
--    last set on the call (the `call.updated` audit row), except a
--    `call_connected` with talk time: the Reports form posts the outcome back
--    with every notes edit, so that one may still be ingest's guess, and talk
--    time decides it as before.
--
-- 2. connected_call_seconds = 50 on Codefox's instance (a brand and the
--    codefox-services pipeline, Decision 10): calls of 50 seconds or more are
--    a conversation, shorter ones an attempt. The product default stays 30, so
--    no other instance changes; an instance that set its own keeps it.
--
-- Leads already moved to Contacted on a call that no longer counts are moved
-- back by scripts/correct-call-contacted.ts, run by hand (dry run first).
--
-- To undo on a test database: ALTER TABLE calls DROP COLUMN outcome_by_hand;
-- DELETE FROM app_settings WHERE key = 'connected_call_seconds'. Production
-- rolls back the image.
SET LOCAL lock_timeout = '5s';

ALTER TABLE calls ADD COLUMN outcome_by_hand boolean NOT NULL DEFAULT false;

UPDATE calls c SET outcome_by_hand = true
WHERE c.provider = 'manual'
   OR (NOT (c.outcome = 'call_connected' AND c.talk_time_sec > 0)
       AND c.outcome = (SELECT a.after->>'outcome' FROM audit_events a
                        WHERE a.action = 'call.updated' AND a.entity_type = 'call' AND a.entity_id = c.id
                          AND a.after->>'outcome' IS NOT NULL
                        ORDER BY a.created_at DESC LIMIT 1));

INSERT INTO app_settings (key, value)
SELECT 'connected_call_seconds', '50'
WHERE EXISTS (SELECT 1 FROM brands)
  AND EXISTS (SELECT 1 FROM pipelines WHERE slug = 'codefox-services')
ON CONFLICT (key) DO NOTHING;
