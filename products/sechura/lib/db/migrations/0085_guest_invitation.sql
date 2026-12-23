-- Store the intended level until the first verified sign-in creates the guest.
ALTER TABLE member_invitation DROP CONSTRAINT member_invitation_role_check;
ALTER TABLE member_invitation ADD CONSTRAINT member_invitation_role_check CHECK (role IN ('admin', 'member', 'guest'));
