-- 0009_otp_session_binding: bind a verified OTP to the browser that verified
-- it, not to the signing token. The token travels in the emailed link and can
-- be forwarded; before this, a verified OTP was keyed on the token alone, so
-- anyone holding the link within the verification window inherited proof of
-- mailbox control they never had. session_hash stores sha256 of an HttpOnly
-- ceremony cookie set at verify time; isOtpVerified now requires it to match.
-- NULL is the direct-link path (subject is dl:<slug>:<email>, bound to the
-- email address instead of a browser) and legacy rows.
ALTER TABLE otp_codes ADD COLUMN session_hash text;
