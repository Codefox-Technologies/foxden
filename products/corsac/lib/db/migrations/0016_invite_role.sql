-- 0016_invite_role: decide the role when you send the invitation.
--
-- Corsac's invite form said "New accounts join as members", and it was telling
-- the truth: `createInvite` had nowhere to put a role, so `consumeInvite`
-- always created a member. Making somebody an admin meant inviting them,
-- waiting for them to accept, and then promoting them on the People page — two
-- steps and a gap in between, for what is one decision.
--
-- Arctic and Fennec both gained a role on their invitations in the same change
-- as this one, so an admin inviting somebody does the identical thing in all
-- three products. DEFAULT 'member' keeps every outstanding invitation exactly
-- as it was.
ALTER TABLE user_invites
  ADD COLUMN role text NOT NULL DEFAULT 'member';

ALTER TABLE user_invites
  ADD CONSTRAINT user_invites_role_check CHECK (role IN ('admin', 'member'));

-- Corsac tracked "revoked" only by deleting the row, which loses the fact that
-- an invitation was withdrawn and by whom. A column, like the other two
-- products, so a withdrawn invitation drops off the pending list without
-- losing its history.
ALTER TABLE user_invites
  ADD COLUMN revoked_at timestamptz;

-- The org's default sharing level for new documents (the Organization settings
-- page). 'admins' matches the `documents.visibility` default from 0015, so a
-- document created before an admin ever visits that page lands exactly where
-- every existing document already is.
ALTER TABLE instance_settings
  ADD COLUMN default_sharing text NOT NULL DEFAULT 'admins';

ALTER TABLE instance_settings
  ADD CONSTRAINT instance_settings_default_sharing_check
  CHECK (default_sharing IN ('org', 'admins', 'private'));
