-- A referral's notes are a history (the review's finding 7; the owner's ruling 7): each decision and each reward's note
-- is appended with who wrote it and when, so a manager's note is never overwritten by another person's.
ALTER TABLE referrals ADD COLUMN notes jsonb NOT NULL DEFAULT '[]'::jsonb
  CONSTRAINT referrals_notes_list CHECK (jsonb_typeof(notes) = 'array');
UPDATE referrals SET notes =
  (CASE WHEN decided_note IS NOT NULL THEN jsonb_build_array(jsonb_build_object('who', 'decision', 'note', decided_note, 'by', decided_by, 'at', updated_at)) ELSE '[]'::jsonb END)
  || (CASE WHEN reward_note IS NOT NULL THEN jsonb_build_array(jsonb_build_object('who', 'referrer', 'state', reward, 'note', reward_note, 'by', reward_by, 'at', reward_at)) ELSE '[]'::jsonb END)
  || (CASE WHEN friend_reward_note IS NOT NULL THEN jsonb_build_array(jsonb_build_object('who', 'friend', 'state', friend_reward, 'note', friend_reward_note, 'by', friend_reward_by, 'at', friend_reward_at)) ELSE '[]'::jsonb END);
ALTER TABLE referrals DROP COLUMN decided_note, DROP COLUMN reward_note, DROP COLUMN friend_reward_note;
