-- CloudTalk dialer campaign name (dialer_data.campaign.name from the call-ended
-- event), so the top-of-funnel report can split by campaign. Null on
-- non-campaign / non-CloudTalk calls.
ALTER TABLE calls ADD COLUMN campaign text;
