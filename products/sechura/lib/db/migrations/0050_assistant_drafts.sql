-- Sechura Work, 0050: the assistant's drafts (Phase 5 lane AA, C29; PRD §9.1 to §9.3, O-22).
--
-- The assistant drafts configuration only as proposals (never ruling 73's apply-at-once), and the
-- review screen says so: a proposal records where it came from and which records the assistant
-- read while drafting it, so a reviewer can see what the draft was based on. The list is ids
-- only; the review shows each reviewer only the records they can read now, and counts the rest.
--
--   origin        'person' (the builders, the JSON form, any API or agent connection) or
--                 'assistant' (drafted by the in-app assistant for the proposer, validated as a
--                 machine channel: lib/changesets/proposals.ts)
--   records_read  the records whose content the assistant was shown while drafting (at most 500)
--   held          an assistant draft only its proposer can see, until they send it for review
--                 (AA review AA-1: a draft can carry anything its proposer can read, so nobody
--                 else sees it before the person it was drafted for has; O-23's "held for a
--                 person to send"). Always false for a person's proposal.
--
-- No transcript is stored anywhere (O-22): the browser holds the conversation, and ai_call (0047)
-- keeps metadata only. No GRANT: wl_app reaches config_proposal as before, wl_portal never.
--
-- Postgres NULL trap (spine §2): both columns are NOT NULL, so the CHECKs can't evaluate to NULL.

ALTER TABLE config_proposal
  ADD COLUMN origin text NOT NULL DEFAULT 'person',
  ADD COLUMN records_read uuid[] NOT NULL DEFAULT '{}',
  ADD COLUMN held boolean NOT NULL DEFAULT false;

ALTER TABLE config_proposal
  ADD CONSTRAINT config_proposal_origin_check CHECK (origin IN ('person', 'assistant')),
  ADD CONSTRAINT config_proposal_records_read_check CHECK (cardinality(records_read) <= 500),
  ADD CONSTRAINT config_proposal_records_read_only_assistant CHECK (origin = 'assistant' OR cardinality(records_read) = 0),
  ADD CONSTRAINT config_proposal_held_only_assistant CHECK (origin = 'assistant' OR NOT held);
