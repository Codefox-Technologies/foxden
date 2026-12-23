import { FrontPageLink, NotFoundAt } from "@/components/rooms/NotFoundAt";
import { VisitorMessage } from "@/components/rooms/VisitorShell";

/**
 * Names no room and no organisation. The way to the front page is offered to everyone, whatever exists, so
 * the answer confirms nothing.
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
