-- Round B's surveys and site capture (B4, the defaults pass; the owner's ruling of 5 Dec, as listening's alert posts):
-- a survey's low-score posts and a form's sign-up posts carry who answered or signed up, their address and their words
-- by default. One switch on each leaves people out; a tool turning it back to carrying is held like a destination added.

ALTER TABLE surveys ADD COLUMN leave_out_people boolean NOT NULL DEFAULT false;
ALTER TABLE forms ADD COLUMN leave_out_people boolean NOT NULL DEFAULT false;
