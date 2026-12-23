-- Outreach (round B, B6, the engine's review M7, 7 Dec 2026): a message matched to a person only by its From address,
-- whose provider could not show that address authenticated (no passing DMARC, aligned SPF or DKIM in its
-- Authentication-Results), is kept marked as not verified: it waits in the Inbox for a person, a stop request in it stops
-- that person's own enrolments only, and an "interested" reply stops nothing. Anyone can write any From address.
ALTER TABLE outreach_messages ADD COLUMN unverified boolean NOT NULL DEFAULT false;
