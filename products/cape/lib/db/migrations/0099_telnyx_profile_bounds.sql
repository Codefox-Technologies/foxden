-- Cape, 0099: the Telnyx outbound profile's bounds are the install's own.
--
-- They were fixed in code (US, ZA, AE and GB; 3 calls at once; USD 25 a day; USD 0.50 a minute), so an install outside
-- those countries could not call its own customers on Telnyx. An admin now sets them in Settings → Calling, and Settings →
-- Provider's repair pushes them to Telnyx. One install has one Telnyx account and one profile, so they live on the
-- install's row. Null keeps the old bounds (`lib/outbound/provider-profile.ts` `DEFAULT_TELNYX_OUTBOUND_PROFILE`), so
-- nothing changes for an install until someone saves new ones. Additive.
ALTER TABLE instance_settings ADD COLUMN IF NOT EXISTS telnyx_profile jsonb;
