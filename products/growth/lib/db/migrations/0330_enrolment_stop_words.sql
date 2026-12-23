-- Growth, 0330 (B6 outreach, lane B): an enrolment that ended without going on keeps the sentence that says why.
--
-- Fennec's sequences arrive with their people waiting for the sequence's Start (the hand-over, held_by 'handover'); at
-- the Start each goes through the same admission as anyone, and one who may not go on is stopped `left_out` with
-- admission's own sentence ("Dev is on the do-not-mail list."), which People in a sequence and the tools show. Words a
-- person reads, never an address or a message.
ALTER TABLE enrolments ADD COLUMN stop_words text CONSTRAINT enrolments_stop_words_check CHECK (stop_words IS NULL OR char_length(stop_words) <= 500);
