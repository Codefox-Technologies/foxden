import type { PageKind } from "@/lib/db/schema";
import { AddToRoomAction } from "@/components/rooms/AddToRoomAction";
import { ExportPdfAction } from "@/components/render/ExportPdfAction";
import { ShareAction } from "@/components/shares/ShareAction";

export interface PageActionProps {
  pageId: string;
  title: string;
  kind: PageKind;
  /** The edit right, on a page that is not in the trash. */
  canEdit: boolean;
}

/**
 * What phase 2 lets a person do with a page beyond its head's own controls: export it to PDF, share it,
 * put it in a room. Each action is its feature's to draw, and each draws nothing until its feature is
 * built, so the page view is today's until then. A page in the trash shows none of them.
 */
export function PageActions(props: PageActionProps) {
  // On a phone the head keeps Share and "More actions" (owner): Export to PDF and Add to a room fold into the
  // menu, which presses their buttons (PageControls' PageMenu), so each keeps its own dialog and status line.
  return (
    <>
      <ExportPdfAction {...props} />
      <ShareAction {...props} />
      <AddToRoomAction {...props} />
    </>
  );
}
