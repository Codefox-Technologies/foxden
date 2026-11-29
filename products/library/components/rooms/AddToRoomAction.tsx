import type { PageActionProps } from "@/components/pages/PageActions";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { AddToRoomDialog } from "./AddToRoomDialog";

/**
 * Add to a room (design §11.1): this page, pinned to a version, as one of a room's items. Only an editor
 * sees it; the dialog reads, when it opens, the rooms this person changes that may show this page.
 */
export function AddToRoomAction({ pageId, title, canEdit }: PageActionProps) {
  if (!canEdit || !roomsEnabled()) return null;
  // On a phone its button folds into the page's "More actions" (components/pages/PageActions.tsx).
  return (
    <span className="lib-phone-fold">
      <AddToRoomDialog pageId={pageId} title={title} />
    </span>
  );
}
