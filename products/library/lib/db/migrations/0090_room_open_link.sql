-- Library, 0090: a room anyone with its link can open (the rooms usability pass, 16 Nov 2026). Additive: two columns,
-- both unset for every row there is (true, else NULL, as `held` is), so no room and no invitation behaves differently
-- until a person chooses it.
--
-- `rooms.open_link`: the room's link lets anyone in who says who they are (a name and an address, taken as given:
-- no code is sent, no domain is asked for). It is the room's managers' choice, made on its page; `self_invite`
-- (the link for an allowed domain, the address checked with a code) is unchanged, and a room has at most one of the two.
-- `invitees.unverified`: an invitation a visitor made for themselves through an open link. Their address was never
-- checked, which the room's People list says, and such a row is the only kind a later visitor giving the same
-- address is handed back (lib/rooms/invitees.ts `joinRoom`): never one a person invited or one whose address was checked.

ALTER TABLE rooms ADD COLUMN open_link boolean;
ALTER TABLE invitees ADD COLUMN unverified boolean;
