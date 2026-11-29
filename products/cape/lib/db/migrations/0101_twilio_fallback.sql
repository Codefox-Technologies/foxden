-- Cape, 0101: the outage message's TwiML Bin, saved in Cape.
--
-- 20 Nov 2026: Settings → Provider now walks a Twilio install through its two TwiML Bins (the apology and voicemail
-- Twilio plays while this server is down) and sets the second Bin's URL as each Cape number's voice fallback. Cape
-- keeps that URL so a number attached later gets the same fallback. The Bins stay at Twilio, outside this server's
-- failure domain: this column only names one. Additive: one nullable column on the one-row instance settings.
ALTER TABLE instance_settings ADD COLUMN IF NOT EXISTS twilio_fallback_url text;
