-- A missing choice keeps the original Twilio default. Only the engine clears
-- switching_since after it has bound the new account and opened dispatch.
CREATE TABLE provider_selection (
  id text PRIMARY KEY DEFAULT 'default' CHECK (id = 'default'),
  driver text CHECK (driver IN ('twilio', 'telnyx')),
  previous_driver text CHECK (previous_driver IN ('twilio', 'telnyx')),
  switching_since timestamptz
);

-- A decision takes the engine lease row lock before it creates an interaction.
-- A switch takes the same lock before checking for live calls. Close the other
-- side of the race while the previous engine is still draining its requests.
CREATE FUNCTION cape_guard_provider_switch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM provider_selection WHERE switching_since IS NOT NULL) THEN
    RAISE EXCEPTION 'provider_switching';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER interactions_provider_switch BEFORE INSERT ON interactions
  FOR EACH ROW WHEN (NEW.state = 'live') EXECUTE FUNCTION cape_guard_provider_switch();

-- Only inspect signed, rejected arrivals on the account settings screen.
CREATE INDEX provider_rejected_incoming ON observation_inbox (id DESC)
  WHERE state = 'quarantined' AND signature_verified = 'yes' AND event_type = 'instruction-request:incoming';
