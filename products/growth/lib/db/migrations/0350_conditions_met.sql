-- Conditional content (round A, A1 DESIGN 7.2): which of the email's conditions held for this reader when it was
-- decided, as '<version>:<condition id>' ('a:c1'). Decided once: by the fan-out as the send starts, for a campaign, and
-- as the person reaches it, for a journey's email; every copy, the web copy and the results read it, never again the
-- rules. Erasing a contact empties it.
ALTER TABLE campaign_recipients ADD COLUMN conditions_met text[] NOT NULL DEFAULT '{}';
