import type { PageActionProps } from "@/components/pages/PageActions";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { AddToRoomDialog } from "./AddToRoomDialog";

/** Only an editor sees it. */
export function AddToRoomAction({ pageId, title, canEdit }: PageActionProps) {
  if (!canEdit || !roomsEnabled()) return null;
  return (
    <span className="lib-phone-fold">
      <AddToRoomDialog pageId={pageId} title={title} />
    </span>
  );
}
