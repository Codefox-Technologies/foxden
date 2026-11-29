-- Full transcript for transcribed activities (Recall meetings now forward the
-- speaker-labelled transcript alongside the summary — parity with a call's
-- transcript). TOAST-stored text, so it never bloats a timeline read that
-- doesn't select it; null on every other activity kind.
ALTER TABLE activities ADD COLUMN transcript text;
