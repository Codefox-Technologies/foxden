-- Pampas, 0021: the captcha keys a manager saves in Pampas' own settings.
--
-- Until now the keys lived only in the server's .env (CAPTCHA_PROVIDER, CAPTCHA_SITE_KEY, CAPTCHA_SECRET), set from
-- Codefox Admin's console or with `foxden config`. A Pampas that runs without Admin can now keep them here instead,
-- from Settings, and they take effect without a restart. The server's keys still win wherever they are set
-- (lib/anti-spam/captcha-keys.ts).
--
-- The secret is stored secretbox-encrypted (lib/crypto/secretbox.ts), as the Fennec pairing secret is. The three
-- columns are all set or all empty.
--
-- Additive: three nullable columns on the one settings row.

ALTER TABLE instance_settings
  ADD COLUMN captcha_provider text,
  ADD COLUMN captcha_site_key text,
  ADD COLUMN captcha_secret_enc text;

ALTER TABLE instance_settings
  ADD CONSTRAINT instance_settings_captcha_provider_check CHECK (captcha_provider IN ('turnstile', 'hcaptcha')),
  ADD CONSTRAINT instance_settings_captcha_together CHECK (
    (captcha_provider IS NULL AND captcha_site_key IS NULL AND captcha_secret_enc IS NULL)
    OR (captcha_provider IS NOT NULL AND captcha_site_key IS NOT NULL AND captcha_secret_enc IS NOT NULL)
  );
