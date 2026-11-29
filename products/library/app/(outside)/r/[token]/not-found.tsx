import { FrontPageLink, NotFoundAt } from "@/components/rooms/NotFoundAt";
import { VisitorMessage } from "@/components/rooms/VisitorShell";

/**
 * A room link that does not open (unknown, revoked, a domain since blocked), or an address that is not in the
 * room: naming no room and no organisation (the old data room's rule). A page address says the page is not in
 * the room and gives the way to the room's front page, to everyone who asks for one, whoever they are and whatever
 * exists (lib/rooms/not-found-at.ts): someone in the room gets back to it, and a link that opens nothing says so there.
 */
export default function RoomNotFound() {
  return (
    <NotFoundAt
      link={<VisitorMessage title="This link is not active" hint="It may have been mistyped, or replaced by a newer one. Ask the person who sent it to you for a fresh link." />}
      page={
        <VisitorMessage title="That page is not in this room" hint="It may have been taken out, or the link mistyped. Everything in the room is on its front page.">
          <FrontPageLink />
        </VisitorMessage>
      }
    />
  );
}
