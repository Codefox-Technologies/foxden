-- 0067_invitation_mailed: when an invitation's link was last emailed to the person it is for.
--
-- An Owner can now have Admin email an invitation (People, "Invite and email"). Null means nothing was emailed: the
-- Owner took the link to send it some other way, or this server has no mail sender. The Invited list reads it, so
-- nobody is told a mail went out that did not.
ALTER TABLE invitations ADD COLUMN mailed_at timestamptz;
