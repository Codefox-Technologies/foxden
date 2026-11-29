-- The fallback timestamp authority over https: Sectigo answers RFC 3161 on https, so a box whose firewall blocks
-- outgoing plain http still gets its trusted timestamp. DigiCert stays first and on http (it serves no https).
-- Only rows still on the old default change; a list somebody edited stays theirs.
ALTER TABLE instance_settings ALTER COLUMN tsa_urls
  SET DEFAULT '["http://timestamp.digicert.com","https://timestamp.sectigo.com"]'::jsonb;
UPDATE instance_settings
  SET tsa_urls = '["http://timestamp.digicert.com","https://timestamp.sectigo.com"]'::jsonb
  WHERE tsa_urls = '["http://timestamp.digicert.com","http://timestamp.sectigo.com"]'::jsonb;
