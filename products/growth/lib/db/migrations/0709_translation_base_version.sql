-- What a translation was read against (round C's languages, the second read's L1'): a hash of its original email's
-- subject and document when a person marked it ready (or saved it while ready). When the original changes after, the
-- translation is said to be older than the email, on its card, in its editor and in the send or publish ask: a finding,
-- never a stop. Null on a translation never marked ready since, which says nothing.
ALTER TABLE campaign_translations ADD COLUMN base_version text;
ALTER TABLE journey_step_translations ADD COLUMN base_version text;
