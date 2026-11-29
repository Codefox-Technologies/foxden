import type { PageActionProps } from "@/components/pages/PageActions";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { ShareDialog } from "./ShareDialog";

/**
 * Share (design §8.4): this page with a colleague, with someone outside by email, or by a link. Only an
 * editor shares, so a reader sees nothing here; the dialog reads the page's shares when it opens.
 */
export function ShareAction({ pageId, title, canEdit }: PageActionProps) {
  if (!canEdit) return null;
  return (
    <div className="lib-share-action">
      <ShareDialog pageId={pageId} title={title} rooms={roomsEnabled()} />
    </div>
  );
}
