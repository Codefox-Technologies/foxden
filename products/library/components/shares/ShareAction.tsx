import type { PageActionProps } from "@/components/pages/PageActions";
import { roomsEnabled } from "@/lib/rooms/enabled";
import { ShareDialog } from "./ShareDialog";

export function ShareAction({ pageId, title, canEdit }: PageActionProps) {
  if (!canEdit) return null;
  return (
    <div className="lib-share-action">
      <ShareDialog pageId={pageId} title={title} rooms={roomsEnabled()} />
    </div>
  );
}
