-- Library, 0036: review threads (phase 3; design §6.7, §6.8; products/library/docs/proposals.md). A thread on
-- a suggestion is one of 0031's comment threads, with anchor kind `proposal`; this says which proposal it is
-- on, and which of its changes. It references 0031's and 0032's tables, and nothing else.
--
-- `change_number` is null for a thread on the suggestion as a whole, and becomes null when the change it was
-- on is revised away (a draft's undecided change whose hash no longer holds is deleted): the discussion stays
-- with the suggestion. The thread's page is the proposal's page; the write path (lib/proposals/threads.ts)
-- holds that, and both go with the page.

CREATE TABLE proposal_threads (
  thread_id        text PRIMARY KEY,
  organisation_id  text NOT NULL,
  proposal_id      text NOT NULL,
  change_number    integer,
  created_at       timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organisation_id, thread_id) REFERENCES comment_threads (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (organisation_id, proposal_id) REFERENCES proposals (organisation_id, id) ON DELETE CASCADE,
  FOREIGN KEY (proposal_id, change_number) REFERENCES proposal_changes (proposal_id, number) ON DELETE SET NULL (change_number)
);
CREATE INDEX proposal_threads_proposal_idx ON proposal_threads (proposal_id, change_number);
