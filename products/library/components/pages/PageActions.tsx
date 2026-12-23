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

export function PageActions(props: PageActionProps & { markdown: boolean }) {
  return (
    <>
      <ExportPdfAction {...props} />
      <ShareAction {...props} />
      <AddToRoomAction {...props} />
    </>
  );
}
