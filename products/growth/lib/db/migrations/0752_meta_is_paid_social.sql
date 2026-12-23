-- Paid social (lib/revenue/channels.ts): Swift's own Meta tracking parameters are utm_source=meta&utm_medium=paid
-- (lib/paid/clicks.ts), which the default paid-social rule 0260 seeded did not list, so a visit from a Meta ad, and
-- the spend Meta reports, landed in Social. The rule gains meta wherever it still holds the list 0260 seeded, whatever
-- its id (Settings saves every rule under a new one); a rule a person changed is theirs and is left. Safe to run twice.
UPDATE channel_rules
SET conditions = '[{"field":"medium","op":"starts","values":["paid"]},{"field":"source","op":"contains","values":["linkedin","facebook","meta","instagram","bsky","bluesky","youtube","reddit","tiktok","mastodon","threads"]}]'::jsonb
WHERE channel_id = 'chn_paid_social'
  AND conditions = '[{"field":"medium","op":"starts","values":["paid"]},{"field":"source","op":"contains","values":["linkedin","facebook","instagram","bsky","bluesky","youtube","reddit","tiktok","mastodon","threads"]}]'::jsonb;
